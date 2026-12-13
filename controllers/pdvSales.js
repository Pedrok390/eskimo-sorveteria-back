const { isApprovalEnvironment } = require("../config/environment");


const mongoose = require("mongoose");

const { createHash } = require("node:crypto");

const Order = require("../models/orders");
const Payment = require("../models/payments");
const PaymentAttempt = require("../models/paymentAttempts");

const User = require("../models/users");
const Store = require("../models/stores");

const CashRegister = require("../models/cash/cashRegister");
const CashSession = require("../models/cash/cashSessions");
const PdvSale = require("../models/cash/pdvSales");

const { attachCashPreview } =
    require("../services/fiscal/nfceCashPreview");

const calculateCart = require("../utils/calculateCart");

const {
    normalizePdvAdjustments,
    applyPdvAdjustments
} = require("../utils/pdvManualAdjustments");
const moveStock = require("../utils/moveStock");

const {
    normalizeCpf,
    isValidCpf
} = require("../utils/validateCpf");

const {
    resolvePaymentTerminal
} = require("../services/payments/terminalService");

const {
    calculateTerminalFee
} = require("../utils/terminalFees");

// =====================================
// CONFIGURAÇÕES
// =====================================

const MAX_ITEMS = 200;
const MAX_QUANTITY = 10000;
const MAX_PAYMENTS = 20;
const MAX_AMOUNT = 1000000000;

const METHODS = [
    "cash",
    "pix",
    "credit",
    "debit",
    "voucher"
];

let indexPromise = null;

// =====================================
// FUNÇÕES AUXILIARES
// =====================================

function fail(message, statusCode = 400) {
    throw Object.assign(
        new Error(message),
        { statusCode }
    );
}

function validId(value) {
    return /^[a-f0-9]{24}$/i.test(
        String(value || "")
    );
}

function validRequestId(value) {
    return typeof value === "string" &&
        /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
            .test(value);
}

function validAmount(value, minimum = 0) {
    return Number.isSafeInteger(value) &&
        value >= minimum &&
        value <= MAX_AMOUNT;
}

function toCents(value) {
    if (
        typeof value !== "number" ||
        !Number.isFinite(value)
    ) {
        fail("Valor monetário inválido", 409);
    }

    const cents = Math.round(value * 100);

    if (
        !validAmount(cents) ||
        Math.abs(value * 100 - cents) > 0.000001
    ) {
        fail("Valor monetário inválido", 409);
    }

    return cents;
}

// =====================================
// GARANTIR ÍNDICES
// =====================================

async function ensureIndexes() {
    if (!indexPromise) {
        indexPromise = PdvSale.createIndexes()
            .catch(error => {
                indexPromise = null;
                throw error;
            });
    }

    return indexPromise;
}

// =====================================
// NORMALIZAR CPF NA NOTA
// =====================================

function normalizeFiscalCpf(value, saleType) {
    // Clientes não identificados continuam
    // utilizando o fluxo de venda existente.

    if (
        value === undefined ||
        value === null ||
        value === ""
    ) {
        return null;
    }

    if (saleType !== "fiscal") {
        fail(
            "O CPF na nota é permitido somente " +
            "na modalidade de venda fiscal."
        );
    }

    const cpf = normalizeCpf(value);

    if (!isValidCpf(cpf)) {
        fail("CPF do consumidor inválido");
    }

    return cpf;
}

// =====================================
// NORMALIZAR PRODUTOS
// =====================================

function normalizeItems(items) {
    if (
        !Array.isArray(items) ||
        !items.length ||
        items.length > MAX_ITEMS
    ) {
        fail("Carrinho inválido");
    }

    const grouped = new Map();

    for (const item of items) {
        if (
            !item ||
            typeof item.productId !== "string" ||
            !validId(item.productId) ||
            !Number.isSafeInteger(item.quantity) ||
            item.quantity < 1 ||
            item.quantity > MAX_QUANTITY
        ) {
            fail("Produto ou quantidade inválida");
        }

        const productId =
            item.productId.toLowerCase();

        const quantity =
            (grouped.get(productId) || 0) +
            item.quantity;

        if (quantity > MAX_QUANTITY) {
            fail(
                "Quantidade máxima por produto excedida"
            );
        }

        grouped.set(productId, quantity);
    }

    return [...grouped.entries()]
        .map(([productId, quantity]) => ({
            productId,
            quantity
        }))
        .sort((a, b) =>
            a.productId.localeCompare(b.productId)
        );
}

// =====================================
// NORMALIZAR PAGAMENTOS
// =====================================

const {
    validFiscalPaymentType,
    requiresFiscalPaymentType
} = require("../utils/fiscalPaymentType");

function normalizePayments(
    payments,
    expectedTotalInCents
) {
    if (
        !Array.isArray(payments) ||
        !payments.length ||
        payments.length > MAX_PAYMENTS
    ) {
        fail("Informe os pagamentos da venda");
    }

    const normalized = [];

    let remaining = expectedTotalInCents;

    for (const payment of payments) {
        if (
            !payment ||
            !METHODS.includes(payment.method)
        ) {
            fail("Forma de pagamento inválida");
        }

        if (payment.processingMode !== "manual") {
            fail(
                "Somente pagamentos manuais são permitidos"
            );
        }

        const {
            method,
            amountInCents,
            receivedInCents,
            changeInCents,
            installments = null,
            pixSource = null,
            fiscalPaymentType = null
        } = payment;

        if (
            !validAmount(amountInCents, 1) ||
            !validAmount(receivedInCents, 1) ||
            !validAmount(changeInCents) ||
            amountInCents > remaining ||
            receivedInCents - changeInCents !==
                amountInCents
        ) {
            fail(
                "Valores de pagamento inconsistentes"
            );
        }

        const terminalId =
            payment.terminalId ?? null;

        if (
            terminalId !== null &&
            (
                typeof terminalId !== "string" ||
                !validId(terminalId)
            )
        ) {
            fail("Maquininha inválida");
        }

        if (method === "cash") {
            if (terminalId) {
                fail("Dinheiro não utiliza maquininha");
            }

            // O dinheiro recebido pode ultrapassar
            // o valor aplicado neste pagamento.
            //
            // O troco nao reduz o saldo restante
            // da compra.
            //
            // A consistencia entre valor recebido,
            // valor aplicado e troco ja foi validada.

        } else if (
            changeInCents !== 0 ||
            receivedInCents !== amountInCents
        ) {
            fail(
                "Troco permitido somente em dinheiro"
            );
        }

        if (method === "pix") {
            if (
                !["direct", "terminal"].includes(
                    pixSource
                )
            ) {
                fail("Origem do Pix inválida");
            }

            if (
                (pixSource === "direct" && terminalId) ||
                (pixSource === "terminal" && !terminalId)
            ) {
                fail(
                    "Configuração de recebimento Pix inválida"
                );
            }

        } else if (pixSource !== null) {
            fail("Origem Pix incompatível");
        }

        if (
            ["credit", "debit", "voucher"].includes(method) &&
            !terminalId
        ) {
            fail("Selecione a maquininha utilizada");
        }

        if (method === "credit") {
            if (
                !Number.isSafeInteger(installments) ||
                installments < 1 ||
                installments > 24 ||
                installments > amountInCents
            ) {
                fail("Parcelamento inválido");
            }

        } else if (installments !== null) {
            fail(
                "Parcelamento permitido apenas no crédito"
            );
        }

        if (
            fiscalPaymentType !== null &&
            !validFiscalPaymentType(
                method,
                fiscalPaymentType
            )
        ) {
            fail("Classificação fiscal do pagamento inválida");
        }

        normalized.push({
            method,
            amountInCents,
            receivedInCents,
            changeInCents,

            terminalId: terminalId
                ? terminalId.toLowerCase()
                : null,

            installments,
            pixSource,

            ...(fiscalPaymentType !== null
                ? { fiscalPaymentType }
                : {})
        });

        remaining -= amountInCents;
    }

    if (remaining !== 0) {
        fail(
            "O total dos pagamentos não corresponde à venda"
        );
    }

    return normalized;
}

// =====================================
// NORMALIZAR VENDA
// =====================================

function normalizeSale(body) {
    const {
        requestId,
        cashRegisterId,
        cashSessionId,
        saleType,
        expectedTotalInCents,
        fiscalCpf
    } = body || {};

    if (!validRequestId(requestId)) {
        fail("Identificador da operação inválido");
    }

    if (
        !validId(cashRegisterId) ||
        !validId(cashSessionId)
    ) {
        fail("Caixa ou sessão inválidos");
    }

    if (!["order", "fiscal"].includes(saleType)) {
        fail("Tipo de venda inválido");
    }

    if (!validAmount(expectedTotalInCents, 1)) {
        fail("Total da venda inválido");
    }

    const cpf = normalizeFiscalCpf(
        fiscalCpf,
        saleType
    );

    const normalizedSale = {
        requestId: requestId.toLowerCase(),

        cashRegisterId:
            String(cashRegisterId).toLowerCase(),

        cashSessionId:
            String(cashSessionId).toLowerCase(),

        saleType,

        expectedTotalInCents,

        items: normalizeItems(body.items),

        payments: normalizePayments(
            body.payments,
            expectedTotalInCents
        )
    };

    // Acrescentar o CPF somente quando informado.
    // Preserva os hashes das vendas anteriores
    // e inclui a identificação na proteção
    // contra duplicidade das novas vendas.

    const adjustments =
        normalizePdvAdjustments(body);

    for (const [field, value] of Object.entries(adjustments)) {
        if (value > 0) {
            normalizedSale[field] = value;
        }
    }

    if (cpf) {
        normalizedSale.fiscalCpf = cpf;
    }

    return normalizedSale;
}

// =====================================
// IDENTIFICADOR DA OPERAÇÃO
// =====================================

function hashSale(sale) {
    return createHash("sha256")
        .update(JSON.stringify(sale))
        .digest("hex");
}

// =====================================
// AUTORIZAÇÃO DENTRO DA TRANSAÇÃO
// =====================================

async function verifyAccess(
    storeId,
    employeeId,
    session
) {
    const employee = await User.findOne({
        _id: employeeId,
        active: true
    }).session(session);

    const store = await Store.findOne({
        _id: storeId,
        active: true
    }).session(session);

    const allowed = employee && store && (
        (
            employee.role === "owner" &&
            store.owners?.some(id =>
                String(id) === String(employee._id)
            )
        ) ||
        (
            employee.role === "employee" &&
            String(employee.store) === String(store._id)
        )
    );

    if (!allowed) {
        fail("Usuário sem acesso à unidade", 403);
    }
}

// =====================================
// SERIALIZAR RESULTADO
// =====================================

// Não retornar os custos internos
// ao operador durante a venda.

function serializeSale(sale, replayed = false) {
    return {
        _id: String(sale._id),

        requestId: sale.requestId,

        orderId: String(sale.order),

        storeId: String(sale.store),

        cashRegisterId:
            String(sale.cashRegister),

        cashSessionId:
            String(sale.cashSession),

        employeeId:
            String(sale.employee),

        saleType: sale.saleType,

        environment: sale.environment,

        status: sale.status,

        totalInCents: sale.totalInCents,

        cashReceivedInCents:
            sale.cashReceivedInCents,

        cashChangeInCents:
            sale.cashChangeInCents,

        cashNetInCents:
            sale.cashNetInCents,

        fiscalRequested:
            sale.saleType === "fiscal",

        createdAt: sale.createdAt,

        replayed
    };
}

// =====================================
// VALIDAR IDENTIFICADOR EXISTENTE
// =====================================

function verifyExistingSale(
    existing,
    hash,
    employeeId
) {
    if (
        String(existing.employee) !== String(employeeId) ||
        existing.requestHash !== hash
    ) {
        fail(
            "Identificador já utilizado em outra operação",
            409
        );
    }

    return serializeSale(existing, true);
}

// =====================================
// VALIDAR CÁLCULO DO CARRINHO
// =====================================

function validateCalculation(calculation, sale) {
    if (
        !calculation ||
        !Array.isArray(calculation.items)
    ) {
        fail("Cálculo da venda inválido", 409);
    }

    const totalInCents =
        toCents(calculation.total);

    if (totalInCents !== sale.expectedTotalInCents) {
        fail(
            "O valor da venda foi alterado. " +
            "Confira novamente os pagamentos.",
            409
        );
    }

    const expectedItems = new Map(
        sale.items.map(item => [
            item.productId,
            item.quantity
        ])
    );

    let subtotal = 0;
    let originalSubtotal = 0;

    for (const item of calculation.items) {
        const productId =
            String(item.product);

        if (
            !validId(item.storeProduct) ||
            !expectedItems.has(productId) ||
            expectedItems.get(productId) !== item.quantity
        ) {
            fail("Itens do cálculo incompatíveis", 409);
        }

        expectedItems.delete(productId);

        const unitPrice =
            toCents(item.unitPrice);

        const originalPrice =
            toCents(item.originalUnitPrice);

        const itemSubtotal =
            toCents(item.subtotal);

        if (
            unitPrice > originalPrice ||
            itemSubtotal !== unitPrice * item.quantity
        ) {
            fail(
                "Subtotal do produto inconsistente",
                409
            );
        }

        subtotal += itemSubtotal;

        originalSubtotal +=
            originalPrice * item.quantity;

        if (
            !validAmount(subtotal) ||
            !validAmount(originalSubtotal)
        ) {
            fail("Total da venda excede o limite", 409);
        }
    }

    if (
        expectedItems.size !== 0 ||
        subtotal !== toCents(calculation.subtotal) ||

        toCents(calculation.manualDiscount) !==
            (sale.manualDiscountCents ?? 0) ||

        toCents(calculation.manualSurcharge) !==
            (sale.manualSurchargeCents ?? 0) ||

        subtotal -
            toCents(calculation.manualDiscount) +
            toCents(calculation.manualSurcharge) !==
                totalInCents ||

        totalInCents !==
            toCents(calculation.adjustedSubtotal) ||
        originalSubtotal !== toCents(calculation.originalSubtotal) ||
        originalSubtotal - subtotal !==
            toCents(calculation.promotionDiscount)
    ) {
        fail("Totais do carrinho inconsistentes", 409);
    }
}

// =====================================
// VALIDAR CUSTOS HISTÓRICOS
// =====================================

// Os custos são obtidos pelo backend.
//
// Produtos sem custo cadastrado recebem
// null e continuam disponíveis para venda.
//
// A ausência de custo não deve impedir
// o atendimento ao cliente.
//
// A validação não modifica o total,
// os pagamentos ou a quantidade vendida.

function validateHistoricalCosts(items) {
    for (const item of items) {
        if (
            !Object.hasOwn(
                item,
                "unitCostInCents"
            )
        ) {
            fail(
                "O cálculo interno não retornou o custo histórico.",
                503
            );
        }

        const cost = item.unitCostInCents;

        if (cost === null) {
            continue;
        }

        if (
            !Number.isSafeInteger(cost) ||
            cost < 0 ||
            !Number.isSafeInteger(
                cost * item.quantity
            )
        ) {
            fail(
                "Custo histórico do produto inconsistente.",
                409
            );
        }
    }
}

// =====================================
// PROCESSAR VENDA
// =====================================

async function createPdvSale(req, res, next) {
    try {
        // Proteção do ambiente principal.

        if (
            !isApprovalEnvironment(mongoose.connection, "PDV_TEST_ENABLED")
        ) {
            fail(
                "Registro de vendas PDV indisponível neste ambiente",
                503
            );
        }

        const sale = normalizeSale(req.body);

        const storeId =
            String(req.store._id);

        const employeeId =
            String(req.currentUser._id);

        const requestHash =
            hashSale(sale);

        await ensureIndexes();

        mongoose.set(
            "transactionAsyncLocalStorage",
            true
        );

        let result;

        try {
            result = await mongoose.connection.transaction(
                async session => {

                    // =====================================
                    // PERMISSÕES
                    // =====================================

                    await verifyAccess(
                        storeId,
                        employeeId,
                        session
                    );

                    // =====================================
                    // IDEMPOTÊNCIA
                    // =====================================

                    const existing = await PdvSale.findOne({
                        store: storeId,
                        requestId: sale.requestId
                    }).session(session);

                    if (existing) {
                        return verifyExistingSale(
                            existing,
                            requestHash,
                            employeeId
                        );
                    }

                    // =====================================
                    // VALIDAR CLASSIFICACAO FISCAL
                    // =====================================

                    if (
                        sale.saleType === "fiscal" &&

                        sale.payments.some(payment =>

                            requiresFiscalPaymentType(
                                payment.method
                            ) &&

                            !validFiscalPaymentType(
                                payment.method,
                                payment.fiscalPaymentType
                            )
                        )
                    ) {
                        fail(
                            "Informe a classificação fiscal " +
                            "do Pix ou Voucher."
                        );
                    }

                    // =====================================
                    // VALIDAR CAIXA
                    // =====================================

                    const register =
                        await CashRegister.findOne({
                            _id: sale.cashRegisterId,
                            store: storeId,
                            active: true
                        }).session(session);

                    if (!register) {
                        fail("Caixa indisponível", 409);
                    }

                    // Bloquear operações concorrentes
                    // de fechamento na mesma sessão.

                    const cashSession =
                        await CashSession.findOneAndUpdate(
                            {
                                _id: sale.cashSessionId,
                                store: storeId,
                                cashRegister: register._id,
                                status: "open"
                            },
                            {
                                $inc: {
                                    __v: 1
                                }
                            },
                            {
                                new: true,
                                session,
                                timestamps: false
                            }
                        );

                    if (!cashSession) {
                        fail(
                            "A sessão de caixa não está aberta",
                            409
                        );
                    }

                    // =====================================
                    // RECALCULAR PREÇOS E PROMOÇÕES
                    // =====================================

                    let calculation;

                    try {
                        // Utilizar o cálculo interno
                        // para preservar o custo de
                        // cada produto na venda.
                        //
                        // A consulta ocorre dentro
                        // da transação do MongoDB.

                        calculation = await calculateCart.forOrder({
                            storeId,

                            items: sale.items,

                            channel: "store",

                            deliveryFee: 0
                        });

                        calculation = applyPdvAdjustments(
                            calculation,
                            sale
                        );

                    } catch (error) {
                        if (
                            /^(Estoque insuficiente|Um ou mais produtos|Loja não encontrada)/i
                                .test(error.message) ||
                            error.message.endsWith(
                                "não está disponível"
                            )
                        ) {
                            fail(error.message, 409);
                        }

                        throw error;
                    }

                    validateCalculation(
                        calculation,
                        sale
                    );

                    // =====================================
                    // VALIDAR CUSTO HISTÓRICO
                    // =====================================

                    validateHistoricalCosts(
                        calculation.items
                    );

                    // =====================================
                    // VALIDAR MAQUININHAS
                    // =====================================

                    const validatedPayments = [];

                    for (const payment of sale.payments) {
                        const terminal =
                            await resolvePaymentTerminal({
                                terminalId:
                                    payment.terminalId,

                                storeId,

                                method:
                                    payment.method,

                                provider: "manual",

                                session
                            });

                        const feeSnapshot =
                            calculateTerminalFee({
                                terminal,

                                method:
                                    payment.method,

                                installments:
                                    payment.installments,

                                amountInCents:
                                    payment.amountInCents
                            });

                        validatedPayments.push({
                            ...payment,
                            terminal,
                            feeSnapshot
                        });
                    }

                    const now = new Date();

                    // =====================================
                    // CRIAR PEDIDO
                    // =====================================

                    const [order] = await Order.create(
                        [
                            {
                                store: storeId,

                                channel: "store",

                                employee: employeeId,

                                // CPF na nota não cria
                                // um cadastro de cliente.

                                customer: {
                                    identified: false
                                },

                                // Os itens incluem:
                                // - Preço original;
                                // - Preço promocional;
                                // - Quantidade;
                                // - Subtotal;
                                // - Custo histórico em centavos.
                                //
                                // Não utilizar custos enviados
                                // pelo frontend.

                                items: calculation.items,

                                originalSubtotal:
                                    calculation.originalSubtotal,

                                promotionDiscount:
                                    calculation.promotionDiscount,

                                subtotal:
                                    calculation.subtotal,

                                manualDiscount: {
                                    type: "fixed",

                                    value:
                                        calculation.manualDiscount,

                                    amount:
                                        calculation.manualDiscount
                                },

                                manualSurcharge: {
                                    type: "fixed",

                                    value:
                                        calculation.manualSurcharge,

                                    amount:
                                        calculation.manualSurcharge
                                },

                                adjustedSubtotal:
                                    calculation.adjustedSubtotal,

                                total:
                                    calculation.total,

                                deliveryFee: 0,

                                fulfillmentMethod:
                                    "in_store",

                                // =====================================
                                // IDENTIFICAÇÃO FISCAL
                                // =====================================

                                fiscalDocument: {
                                    requested:
                                        sale.saleType === "fiscal",

                                    includeCpf:
                                        Boolean(sale.fiscalCpf),

                                    cpf:
                                        sale.fiscalCpf || null,

                                    issued: false
                                },

                                // Estrutura financeira V2.

                                paymentSchemaVersion: 2,

                                paymentEnvironment: "test",

                                paymentStatus: "paid",

                                paidAt: now,

                                stockReservation: {
                                    status: "consumed",
                                    consumedAt: now
                                },

                                status: "completed"
                            }
                        ],
                        { session }
                    );

                    // =====================================
                    // REGISTRAR PAGAMENTOS
                    // =====================================

                    const paymentDocuments = [];

                    const attemptDocuments = [];

                    let cashReceivedInCents = 0;
                    let cashChangeInCents = 0;
                    let cashNetInCents = 0;

                    for (
                        let index = 0;
                        index < validatedPayments.length;
                        index++
                    ) {
                        const payment =
                            validatedPayments[index];

                        const paymentId =
                            new mongoose.Types.ObjectId();

                        const attemptId =
                            new mongoose.Types.ObjectId();

                        const paymentRequestId =
                            `${sale.requestId}:${index + 1}`;

                        paymentDocuments.push({
                            _id: paymentId,

                            order: order._id,

                            store: storeId,

                            requestId: paymentRequestId,

                            method: payment.method,

                            amountInCents:
                                payment.amountInCents,

                            currency: "BRL",

                            receivedAmountInCents:
                                payment.receivedInCents,

                            changeInCents:
                                payment.changeInCents,

                            status: "approved",

                            approvedAttempt:
                                attemptId,

                            employee: employeeId,

                            approvedAt: now
                        });

                        attemptDocuments.push({
                            _id: attemptId,

                            payment: paymentId,

                            requestId: paymentRequestId,

                            provider: "manual",

                            merchantAccount:
                                `store:${storeId}`,

                            processingMode: "manual",

                            fiscalPaymentType:
                                payment.fiscalPaymentType ?? null,

                            environment: "test",

                            idempotencyKey:
                                paymentRequestId,

                            amountInCents:
                                payment.amountInCents,

                            currency: "BRL",

                            terminal:
                                payment.terminal?._id || null,

                            terminalSnapshot: {
                                name:
                                    payment.terminal?.name || null,

                                operator:
                                    payment.terminal?.operator || null
                            },

                            card: {
                                installments:
                                    payment.installments
                            },

                            feeSnapshot:
                                payment.feeSnapshot,

                            status: "approved",

                            providerStatus:
                                "manual_approved",

                            active: false,

                            approvedAt: now,

                            providerUpdatedAt: now,

                            lastSyncedAt: now
                        });

                        if (payment.method === "cash") {
                            cashReceivedInCents +=
                                payment.receivedInCents;

                            cashChangeInCents +=
                                payment.changeInCents;

                            cashNetInCents +=
                                payment.amountInCents;
                        }
                    }

                    // Operações sequenciais dentro
                    // da mesma transação.

                    await Payment.insertMany(
                        paymentDocuments,
                        { session }
                    );

                    await PaymentAttempt.insertMany(
                        attemptDocuments,
                        { session }
                    );

                    // =====================================
                    // BAIXAR ESTOQUE
                    // =====================================

                    for (const item of calculation.items) {
                        await moveStock({
                            storeProductId:
                                item.storeProduct,

                            type: "sale",

                            direction: "out",

                            quantity:
                                item.quantity,

                            reason:
                                `Venda PDV ${order._id}`,

                            order:
                                order._id,

                            employee:
                                employeeId,

                            session
                        });
                    }

                    // =====================================
                    // VINCULAR VENDA À SESSÃO
                    // =====================================

                    const [record] = await PdvSale.create(
                        [
                            {
                                store: storeId,

                                cashRegister:
                                    register._id,

                                cashSession:
                                    cashSession._id,

                                employee:
                                    employeeId,

                                order:
                                    order._id,

                                requestId:
                                    sale.requestId,

                                requestHash,

                                saleType:
                                    sale.saleType,

                                environment:
                                    "test",

                                totalInCents:
                                    sale.expectedTotalInCents,

                                cashReceivedInCents,

                                cashChangeInCents,

                                cashNetInCents,

                                status:
                                    "completed"
                            }
                        ],
                        { session }
                    );

                    return serializeSale(record);
                },
                {
                    readPreference: "primary",

                    readConcern: {
                        level: "snapshot"
                    },

                    writeConcern: {
                        w: "majority"
                    }
                }
            );

        } catch (error) {

            // Recuperar resultado de tentativas
            // concorrentes ou commits indefinidos.

            if (
                error.code === 11000 ||
                error.hasErrorLabel?.(
                    "UnknownTransactionCommitResult"
                )
            ) {
                const existing = await PdvSale.findOne({
                    store: storeId,

                    requestId: sale.requestId
                });

                if (existing) {
                    result = verifyExistingSale(
                        existing,
                        requestHash,
                        employeeId
                    );

                } else {
                    throw error;
                }

            } else {
                throw error;
            }
        }

        // Preparacao fiscal apos o commit financeiro.
        // Nunca repetir pagamentos ou movimentacoes.

        result = await attachCashPreview(
            result,
            "prepare"
        );

        res.set("Cache-Control", "no-store");

        return res
            .status(result.replayed ? 200 : 201)
            .json({
                message:
                    "Venda registrada com sucesso no ambiente de testes",

                sale: result
            });

    } catch (error) {
        if (error.statusCode) {
            return res.status(error.statusCode).json({
                message: error.message
            });
        }

        // Não registrar dados pessoais
        // ou o conteúdo da requisição nos logs.

        console.error(
            "[PDV] Falha ao registrar venda:",
            error.name,
            error.code || ""
        );

        return res.status(503).json({
            message:
                "Não foi possível confirmar o resultado da venda. " +
                "Consulte ou repita a operação com o mesmo identificador."
        });
    }
}

// =====================================
// RECUPERAR RESULTADO DE UMA VENDA
// =====================================

async function getPdvSaleByRequestId(
    req,
    res,
    next
) {
    try {
        if (
            !isApprovalEnvironment(mongoose.connection, "PDV_TEST_ENABLED")
        ) {
            fail(
                "Registro de vendas PDV indisponível neste ambiente",
                503
            );
        }

        const { requestId } = req.params;

        if (!validRequestId(requestId)) {
            fail("Identificador inválido");
        }

        const sale = await PdvSale.findOne({
            store: req.store._id,

            employee: req.currentUser._id,

            requestId:
                requestId.toLowerCase()
        }).lean();

        if (!sale) {
            fail(
                "Nenhuma venda confirmada com este identificador",
                404
            );
        }

        res.set("Cache-Control", "no-store");

        const result = await attachCashPreview(
            serializeSale(sale, true),
            "read"
        );

        return res.json({
            sale: result
        });

    } catch (error) {
        if (error.statusCode) {
            return res.status(error.statusCode).json({
                message: error.message
            });
        }

        return res.status(503).json({
            message:
                "Não foi possível consultar o resultado da venda"
        });
    }
}

// =====================================
// EXPORTAR CONTROLLERS
// =====================================

async function recoverPdvFiscalPreview(req, res) {

    try {

        if (

            process.env.PDV_FISCAL_OFFLINE_PREVIEW_ENABLED !== "true" ||

            !isApprovalEnvironment(
                mongoose.connection,
                "PDV_TEST_ENABLED"
            ) ||

            !isApprovalEnvironment(
                mongoose.connection,
                "FISCAL_CERTIFICATE_TEST_ENABLED"
            )

        ) {

            return res.status(503).json({

                message:
                    "Preparação fiscal experimental desabilitada."
            });
        }

        const { requestId } = req.params;

        if (!validRequestId(requestId)) {

            return res.status(400).json({
                message: "Identificador inválido."
            });
        }

        const sale = await PdvSale.findOne({

            store: req.store._id,

            employee: req.currentUser._id,

            requestId: requestId.toLowerCase(),

            environment: "test",

            saleType: "fiscal",

            status: "completed"

        }).lean();

        if (!sale) {

            return res.status(404).json({

                message:
                    "Venda fiscal não localizada."
            });
        }

        // Somente recuperar o documento fiscal.
        // Nenhuma movimentacao financeira ou de estoque.

        const result = await attachCashPreview(

            serializeSale(sale, true),

            "prepare"
        );

        res.set("Cache-Control", "no-store");

        return res.json({
            sale: result
        });

    } catch {

        return res.status(503).json({

            message:
                "Não foi possível recuperar o documento fiscal."
        });
    }
}

module.exports = {
    normalizePayments,

    recoverPdvFiscalPreview,
    createPdvSale,
    getPdvSaleByRequestId
};

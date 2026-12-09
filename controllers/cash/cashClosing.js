
const mongoose = require("mongoose");
const crypto = require("crypto");

// =====================================
// MODELS
// =====================================

const CashSession = require("../../models/cash/cashSessions");
const CashRegister = require("../../models/cash/cashRegister");
const CashMovement = require("../../models/cash/cashMovements");

const CashClosing = require("../../models/cash/cashClosings");
const CashGroupClosing = require("../../models/cash/cashGroupClosings");

const PdvSale = require("../../models/cash/pdvSales");
const PdvSaleCancellation = require("../../models/cash/pdvSaleCancellations");

const Order = require("../../models/orders");
const Payment = require("../../models/payments");
const PaymentAttempt = require("../../models/paymentAttempts");

const User = require("../../models/users");
const Store = require("../../models/stores");

// =====================================
// CONFIGURAÇÕES
// =====================================

const DENOMINATIONS = [
    20000, 10000, 5000, 2000,
    1000, 500, 200,
    100, 50, 25, 10, 5, 1
];

const ELECTRONIC_METHODS = [
    "pix",
    "credit",
    "debit",
    "voucher"
];

const METHODS = [
    "cash",
    ...ELECTRONIC_METHODS
];

const CLOSING_MODES = [
    "individual",
    "group",
    "both"
];

const DEFAULT_CLOSING_MODE = "both";

const CASH_FIELDS = [
    "openingCashInCents",
    "cashSalesInCents",
    "cashRefundsInCents",
    "suppliesInCents",
    "withdrawalsInCents",
    "expectedCashInCents",
    "movementCount",
    "legacyMovementCount"
];

const SALES_FIELDS = [
    "totalSales",
    "cancelledSales",
    "validSales",
    "grossInCents",
    "refundedInCents",
    "netInCents"
];

const ELECTRONIC_FIELDS = [
    "grossInCents",
    "refundedInCents",
    "netInCents"
];

const TRANSACTION_OPTIONS = {
    readConcern: {
        level: "snapshot"
    },

    writeConcern: {
        w: "majority"
    }
};

const indexPromises = new Map();

// =====================================
// FUNÇÕES AUXILIARES
// =====================================

function fail(
    message,
    statusCode = 409,
    closingCode = null
) {
    throw Object.assign(
        new Error(message),
        {
            statusCode,
            closingCode
        }
    );
}

function errorPrefix(mode) {
    return mode === "group"
        ? "CASH_GROUP"
        : "CASH_CLOSING";
}

function rejectInput(mode, message) {
    fail(
        message,
        400,
        `${errorPrefix(mode)}_INVALID_INPUT`
    );
}

function validId(value) {
    return (
        typeof value === "string" &&
        /^[a-f0-9]{24}$/i.test(value)
    );
}

function validRequestId(value) {
    return (
        typeof value === "string" &&
        /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
            .test(value)
    );
}

function sameId(first, second) {
    return String(first) === String(second);
}

function validAmount(value) {
    return (
        Number.isSafeInteger(value) &&
        value >= 0
    );
}

function addAmounts(first, second) {
    const result = first + second;

    if (
        !Number.isSafeInteger(first) ||
        !Number.isSafeInteger(second) ||
        !Number.isSafeInteger(result)
    ) {
        fail(
            "Limite de cálculo financeiro excedido."
        );
    }

    return result;
}

function toCents(value) {
    if (
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        value < 0
    ) {
        return null;
    }

    const cents = Math.round(value * 100);

    return validAmount(cents)
        ? cents
        : null;
}

function shortId(value) {
    return String(value).slice(-8).toUpperCase();
}

function terminalKey(id) {
    return id || "without-terminal";
}

function belongsToSession(record, cashSession) {
    return (
        sameId(record.store, cashSession.store) &&

        sameId(
            record.cashRegister,
            cashSession.cashRegister
        ) &&

        sameId(
            record.cashSession,
            cashSession._id
        )
    );
}

function emptyTotals(fields) {
    return Object.fromEntries(
        fields.map(field => [field, 0])
    );
}

function accumulate(target, source, fields) {
    for (const field of fields) {
        target[field] = addAmounts(
            target[field],
            source[field]
        );
    }
}

function ensureIndexes(model) {
    if (!indexPromises.has(model)) {
        const promise = model
            .createIndexes()
            .catch(error => {
                indexPromises.delete(model);
                throw error;
            });

        indexPromises.set(model, promise);
    }

    return indexPromises.get(model);
}

function hashInput(input) {
    return crypto
        .createHash("sha256")
        .update(JSON.stringify(input))
        .digest("hex");
}

function revisionFilter(revision) {
    return revision === 0
        ? {
            $or: [
                { __v: 0 },
                {
                    __v: {
                        $exists: false
                    }
                }
            ]
        }
        : {
            __v: revision
        };
}

// =====================================
// AUTORIZAÇÃO COMPARTILHADA
// =====================================

async function verifyAccess(
    req,
    session,
    mode = "individual"
) {
    const user = await User.findOne({
        _id: req.currentUser._id,
        active: true
    })
        .select("name role store active")
        .session(session)
        .lean();

    const store = await Store.findOne({
        _id: req.store._id,
        active: true
    })
        .select("name code owners cashSettings")
        .session(session)
        .lean();

    const authorized = user && store && (
        (
            user.role === "owner" &&
            store.owners?.some(
                id => sameId(id, user._id)
            )
        ) ||

        (
            user.role === "employee" &&
            sameId(user.store, store._id)
        )
    );

    const prefix = errorPrefix(mode);

    if (!authorized) {
        fail(
            mode === "group"
                ? "Usuário sem acesso à unidade."
                : "Usuário ou caixa sem acesso à unidade.",

            403,

            `${prefix}_ACCESS_DENIED`
        );
    }

    let register = null;

    if (mode === "individual") {
        register = await CashRegister.findOne({
            _id: req.cashRegister._id,
            store: store._id,
            active: true
        })
            .select("name code store")
            .session(session)
            .lean();

        if (!register) {
            fail(
                "Usuário ou caixa sem acesso à unidade.",
                403,
                "CASH_CLOSING_ACCESS_DENIED"
            );
        }
    }

    return {
        user,
        store,
        register
    };
}

// =====================================
// MODALIDADE DE FECHAMENTO
// =====================================

function resolveClosingMode(store) {
    const mode =
        store?.cashSettings?.closingMode;

    if (mode === undefined) {
        return DEFAULT_CLOSING_MODE;
    }

    if (!CLOSING_MODES.includes(mode)) {
        return null;
    }

    return mode;
}

function verifyClosingMode(
    store,
    requestedMode = "individual"
) {
    const mode =
        resolveClosingMode(store);

    const prefix =
        errorPrefix(requestedMode);

    if (
        mode === null &&
        requestedMode === "individual"
    ) {
        fail(
            "A configuração de fechamento da unidade é inválida.",
            409,
            "CASH_CLOSING_INVALID_MODE"
        );
    }

    if (![requestedMode, "both"].includes(mode)) {
        fail(
            requestedMode === "group"
                ? "A unidade não está configurada para fechamento em grupo."
                : "A unidade não está configurada para fechamento individual.",

            409,

            `${prefix}_MODE_NOT_ALLOWED`
        );
    }

    return mode;
}

// =====================================
// NORMALIZAÇÃO COMPARTILHADA
// =====================================

function validateFields(
    record,
    allowedFields,
    mode
) {
    if (
        !record ||
        typeof record !== "object" ||
        Array.isArray(record) ||

        Object.keys(record).some(
            key => !allowedFields.includes(key)
        )
    ) {
        rejectInput(
            mode,
            "Campos de fechamento inválidos."
        );
    }
}

function normalizeText(value, maxLength, mode) {
    if (
        value === undefined ||
        value === null
    ) {
        return "";
    }

    if (
        typeof value !== "string" ||
        value.trim().length > maxLength
    ) {
        rejectInput(
            mode,
            "Texto de observação inválido."
        );
    }

    return value.trim();
}

// =====================================
// NORMALIZAR DINHEIRO
// =====================================

function normalizeCashCount(
    records,
    mode = "individual"
) {
    if (
        !Array.isArray(records) ||
        records.length !== DENOMINATIONS.length
    ) {
        rejectInput(
            mode,
            "Informe a quantidade de todas as cédulas e moedas."
        );
    }

    const quantities = new Map();

    for (const record of records) {
        if (mode === "group") {
            validateFields(
                record,
                ["value", "quantity"],
                mode
            );
        }

        if (
            !record ||

            !DENOMINATIONS.includes(record.value) ||

            quantities.has(record.value) ||

            !validAmount(record.quantity) ||

            record.quantity > 100000
        ) {
            rejectInput(
                mode,
                "Contagem de cédulas ou moedas inválida."
            );
        }

        quantities.set(
            record.value,
            record.quantity
        );
    }

    const denominations =
        DENOMINATIONS.map(value => ({
            value,
            quantity: quantities.get(value)
        }));

    const total = denominations.reduce(
        (sum, item) =>
            addAmounts(
                sum,
                item.value * item.quantity
            ),
        0
    );

    // Preservar a estrutura e ordem dos campos
    // utilizados no hash das requisições.

    return {
        denominations,
        total
    };
}

// =====================================
// NORMALIZAR MAQUININHAS
// =====================================

function normalizeTerminals(
    records,
    mode = "individual"
) {
    if (
        !Array.isArray(records) ||
        records.length > 200
    ) {
        rejectInput(
            mode,
            "Conferência de maquininhas inválida."
        );
    }

    const registeredTerminals = new Set();

    const terminals = records.map(record => {
        if (mode === "group") {
            validateFields(
                record,
                ["terminalId", "methods"],
                mode
            );
        }

        if (
            !record ||

            (
                record.terminalId !== null &&
                !validId(record.terminalId)
            )
        ) {
            rejectInput(
                mode,
                "Identificador de maquininha inválido."
            );
        }

        const terminalId =
            record.terminalId === null
                ? null
                : record.terminalId.toLowerCase();

        const key = terminalKey(terminalId);

        if (registeredTerminals.has(key)) {
            rejectInput(
                mode,
                "Maquininha informada mais de uma vez."
            );
        }

        registeredTerminals.add(key);

        if (
            !Array.isArray(record.methods) ||

            record.methods.length !==
                ELECTRONIC_METHODS.length
        ) {
            rejectInput(
                mode,
                "Informe os valores de Pix, crédito, débito e voucher."
            );
        }

        const amounts = new Map();

        for (const item of record.methods) {
            if (mode === "group") {
                validateFields(
                    item,
                    ["method", "countedInCents"],
                    mode
                );
            }

            if (
                !item ||

                !ELECTRONIC_METHODS.includes(
                    item.method
                ) ||

                amounts.has(item.method) ||

                !Number.isSafeInteger(
                    item.countedInCents
                ) ||

                Math.abs(item.countedInCents) >
                    1000000000000
            ) {
                rejectInput(
                    mode,
                    "Valor de pagamento eletrônico inválido."
                );
            }

            amounts.set(
                item.method,
                item.countedInCents
            );
        }

        return {
            terminalId,

            methods: ELECTRONIC_METHODS.map(
                method => ({
                    method,

                    countedInCents:
                        amounts.get(method)
                })
            )
        };
    });

    return terminals.sort(
        (first, second) =>
            terminalKey(first.terminalId)
                .localeCompare(
                    terminalKey(second.terminalId)
                )
    );
}

// =====================================
// NORMALIZAR FECHAMENTO INDIVIDUAL
// =====================================

function normalizeIndividualInput(body) {
    const mode = "individual";

    validateFields(
        body,
        [
            "requestId",
            "expectedRevision",
            "cashCount",
            "terminals",
            "differenceReason",
            "closingNotes",
            "confirmed"
        ],
        mode
    );

    const requestId =
        typeof body.requestId === "string"
            ? body.requestId.trim().toLowerCase()
            : "";

    if (!validRequestId(requestId)) {
        rejectInput(
            mode,
            "Identificador do fechamento inválido."
        );
    }

    if (!validAmount(body.expectedRevision)) {
        rejectInput(
            mode,
            "Revisão da sessão inválida."
        );
    }

    if (body.confirmed !== true) {
        fail(
            "Confirme a conferência do caixa.",
            400,
            "CASH_CLOSING_NOT_CONFIRMED"
        );
    }

    // Não alterar a ordem dos campos.
    // Necessário para preservar o hash anterior.

    return {
        requestId,

        expectedRevision:
            body.expectedRevision,

        cashCount:
            normalizeCashCount(body.cashCount, mode),

        terminals:
            normalizeTerminals(body.terminals, mode),

        differenceReason:
            normalizeText(body.differenceReason, 500, mode),

        closingNotes:
            normalizeText(body.closingNotes, 1000, mode),

        confirmed: true
    };
}

// =====================================
// NORMALIZAR SESSÕES DO GRUPO
// =====================================

function normalizeGroupSessions(records) {
    if (
        !Array.isArray(records) ||
        records.length < 1 ||
        records.length > 100
    ) {
        rejectInput(
            "group",
            "Informe entre 1 e 100 sessões de caixa."
        );
    }

    const sessionIds = new Set();
    const registerIds = new Set();

    const sessions = records.map(item => {
        validateFields(
            item,
            [
                "cashSessionId",
                "cashRegisterId",
                "expectedRevision",
                "cashCount"
            ],
            "group"
        );

        if (
            !validId(item.cashSessionId) ||
            !validId(item.cashRegisterId) ||
            !validAmount(item.expectedRevision)
        ) {
            rejectInput(
                "group",
                "Identificador ou revisão de caixa inválido."
            );
        }

        const cashSessionId =
            item.cashSessionId.toLowerCase();

        const cashRegisterId =
            item.cashRegisterId.toLowerCase();

        if (
            sessionIds.has(cashSessionId) ||
            registerIds.has(cashRegisterId)
        ) {
            rejectInput(
                "group",
                "Existe um caixa duplicado no grupo."
            );
        }

        sessionIds.add(cashSessionId);
        registerIds.add(cashRegisterId);

        return {
            cashSessionId,
            cashRegisterId,

            expectedRevision:
                item.expectedRevision,

            cashCount:
                normalizeCashCount(
                    item.cashCount,
                    "group"
                )
        };
    });

    return sessions.sort(
        (first, second) =>
            first.cashSessionId.localeCompare(
                second.cashSessionId
            )
    );
}

// =====================================
// NORMALIZAR FECHAMENTO EM GRUPO
// =====================================

function normalizeGroupInput(body) {
    const mode = "group";

    validateFields(
        body,
        [
            "requestId",
            "sessions",
            "terminals",
            "differenceReason",
            "closingNotes",
            "confirmed"
        ],
        mode
    );

    if (!validRequestId(body.requestId)) {
        rejectInput(
            mode,
            "Identificador de operação inválido."
        );
    }

    if (body.confirmed !== true) {
        fail(
            "Confirme a conferência do grupo.",
            400,
            "CASH_GROUP_NOT_CONFIRMED"
        );
    }

    return {
        requestId:
            body.requestId.toLowerCase(),

        sessions:
            normalizeGroupSessions(body.sessions),

        terminals:
            normalizeTerminals(body.terminals, mode),

        differenceReason:
            normalizeText(body.differenceReason, 500, mode),

        closingNotes:
            normalizeText(body.closingNotes, 1000, mode),

        confirmed: true
    };
}

// =====================================
// AGRUPAR PAGAMENTOS
// =====================================

function createTotals() {
    return {
        paymentCount: 0,
        grossInCents: 0,
        refundedInCents: 0,
        netInCents: 0
    };
}

function addPayment(totals, amount, refunded) {
    totals.paymentCount += 1;

    totals.grossInCents = addAmounts(
        totals.grossInCents,
        amount
    );

    totals.refundedInCents = addAmounts(
        totals.refundedInCents,
        refunded
    );

    totals.netInCents =
        totals.grossInCents -
        totals.refundedInCents;
}

function groupByOrder(records) {
    const grouped = new Map();

    for (const record of records) {
        const key = String(record.order);

        if (!grouped.has(key)) {
            grouped.set(key, []);
        }

        grouped.get(key).push(record);
    }

    return grouped;
}

// =====================================
// VALIDAR CANCELAMENTOS E ESTORNOS
// =====================================

function validateCancellation({
    cancellation,
    sale,
    order,
    payments,
    cashSession,
    cashRefund,
    totalRefund
}) {
    const saleId = shortId(sale._id);

    if (!cancellation) {
        if (
            totalRefund !== 0 ||
            order.status !== "completed" ||
            order.paymentStatus !== "paid"
        ) {
            fail(
                `Venda #${saleId} possui situação financeira incompatível.`
            );
        }

        return;
    }

    if (
        !belongsToSession(cancellation, cashSession) ||

        !sameId(cancellation.pdvSale, sale._id) ||

        !sameId(cancellation.order, order._id) ||

        cancellation.environment !== "test" ||

        cancellation.refundConfirmed !== true ||

        cancellation.stockReturnConfirmed !== true ||

        cancellation.refundInCents !== sale.totalInCents ||

        totalRefund !== sale.totalInCents ||

        order.status !== "cancelled" ||

        order.paymentStatus !== "refunded"
    ) {
        fail(
            `Cancelamento da venda #${saleId} precisa ser conferido.`
        );
    }

    const version =
        cancellation.schemaVersion ?? 1;

    // Compatibilidade com cancelamentos antigos.

    if (version === 1) {
        if (
            cancellation.refundMethod !== "cash" ||

            payments.length !== 1 ||

            payments[0].method !== "cash" ||

            cashRefund !== cancellation.refundInCents
        ) {
            fail(
                `Cancelamento antigo da venda #${saleId} inconsistente.`
            );
        }

        return;
    }

    if (version !== 2) {
        fail(
            `Versão de cancelamento desconhecida na venda #${saleId}.`
        );
    }

    if (
        cancellation.cashRefundInCents !== cashRefund ||

        cancellation.electronicRefundInCents !==
            totalRefund - cashRefund ||

        !Array.isArray(cancellation.refunds) ||

        cancellation.refunds.length !== payments.length
    ) {
        fail(
            `Valores de estorno da venda #${saleId} inconsistentes.`
        );
    }

    const paymentMap = new Map(
        payments.map(payment => [
            String(payment._id),
            payment
        ])
    );

    const checkedPayments = new Set();

    for (const refund of cancellation.refunds) {
        const paymentId = String(refund.payment);
        const payment = paymentMap.get(paymentId);

        if (
            !payment ||

            checkedPayments.has(paymentId) ||

            refund.confirmed !== true ||

            refund.processingMode !== "manual" ||

            refund.method !== payment.method ||

            refund.amountInCents !==
                payment.refundedAmountInCents ||

            !sameId(
                refund.paymentAttempt,
                payment.approvedAttempt
            )
        ) {
            fail(
                `Estorno individual da venda #${saleId} inconsistente.`
            );
        }

        checkedPayments.add(paymentId);
    }
}

// =====================================
// CALCULAR PRÉVIA FINANCEIRA INDIVIDUAL
// =====================================

async function buildClosingPreview(
    cashSession,
    session
) {
    const openingCash =
        cashSession.openingCount?.total;

    if (!validAmount(openingCash)) {
        fail(
            "A contagem de abertura está inconsistente."
        );
    }

    // =====================================
    // CONSULTAR REGISTROS DA SESSÃO
    // =====================================

    const sales = await PdvSale.find({
        cashSession: cashSession._id
    })
        .select(
            "store cashRegister cashSession order " +
            "environment status totalInCents " +
            "cashReceivedInCents cashChangeInCents " +
            "cashNetInCents"
        )
        .session(session)
        .lean();

    const orderIds =
        sales.map(sale => sale.order);

    const orders = await Order.find({
        _id: {
            $in: orderIds
        }
    })
        .select(
            "store channel status paymentStatus " +
            "paymentSchemaVersion paymentEnvironment total"
        )
        .session(session)
        .lean();

    const payments = await Payment.find({
        order: {
            $in: orderIds
        }
    })
        .select(
            "order store method currency status " +
            "amountInCents receivedAmountInCents " +
            "changeInCents refundedAmountInCents " +
            "approvedAttempt approvedAt"
        )
        .session(session)
        .lean();

    const attempts = await PaymentAttempt.find({
        _id: {
            $in: payments
                .map(payment => payment.approvedAttempt)
                .filter(Boolean)
        }
    })
        .select(
            "payment terminal terminalSnapshot " +
            "processingMode environment status " +
            "amountInCents refundedAmountInCents currency"
        )
        .session(session)
        .lean();

    const cancellations =
        await PdvSaleCancellation.find({
            $or: [
                {
                    cashSession: cashSession._id
                },
                {
                    pdvSale: {
                        $in: sales.map(sale => sale._id)
                    }
                },
                {
                    order: {
                        $in: orderIds
                    }
                }
            ]
        })
            .session(session)
            .lean();

    const movements = await CashMovement.find({
        cashSession: cashSession._id
    })
        .select(
            "store cashRegister cashSession " +
            "environment type amount"
        )
        .session(session)
        .lean();

    // =====================================
    // ORGANIZAR REGISTROS RELACIONADOS
    // =====================================

    const ordersById = new Map(
        orders.map(order => [
            String(order._id),
            order
        ])
    );

    const attemptsById = new Map(
        attempts.map(attempt => [
            String(attempt._id),
            attempt
        ])
    );

    const paymentsByOrder =
        groupByOrder(payments);

    const salesById = new Map(
        sales.map(sale => [
            String(sale._id),
            sale
        ])
    );

    const cancellationsBySale = new Map();

    for (const cancellation of cancellations) {
        const key =
            String(cancellation.pdvSale);

        if (
            !salesById.has(key) ||
            cancellationsBySale.has(key)
        ) {
            fail(
                "Existe um cancelamento sem vínculo válido com a sessão."
            );
        }

        cancellationsBySale.set(
            key,
            cancellation
        );
    }

    const methods = new Map(
        METHODS.map(method => [
            method,
            {
                method,
                ...createTotals()
            }
        ])
    );

    const terminalGroups = new Map();

    let totalSales = 0;
    let cancelledSales = 0;
    let grossSales = 0;
    let refundedSales = 0;

    // =====================================
    // CONFERIR CADA VENDA
    // =====================================

    for (const sale of sales) {
        const saleId =
            shortId(sale._id);

        if (
            !belongsToSession(sale, cashSession) ||

            sale.environment !== "test" ||

            sale.status !== "completed" ||

            !validAmount(sale.totalInCents) ||

            sale.totalInCents === 0 ||

            !validAmount(sale.cashReceivedInCents) ||

            !validAmount(sale.cashChangeInCents) ||

            !validAmount(sale.cashNetInCents) ||

            sale.cashReceivedInCents -
                sale.cashChangeInCents !==
                sale.cashNetInCents
        ) {
            fail(
                `Registro da venda #${saleId} inconsistente.`
            );
        }

        const order =
            ordersById.get(String(sale.order));

        if (
            !order ||

            !sameId(order.store, cashSession.store) ||

            order.channel !== "store" ||

            order.paymentSchemaVersion !== 2 ||

            order.paymentEnvironment !== "test" ||

            toCents(order.total) !== sale.totalInCents
        ) {
            fail(
                `Pedido da venda #${saleId} inconsistente.`
            );
        }

        const salePayments =
            paymentsByOrder.get(String(order._id)) || [];

        if (!salePayments.length) {
            fail(
                `Venda #${saleId} sem pagamentos registrados.`
            );
        }

        let saleGross = 0;
        let saleRefund = 0;

        let cashReceived = 0;
        let cashChange = 0;
        let cashNet = 0;
        let cashRefund = 0;

        const usedAttempts = new Set();

        // =====================================
        // CONFERIR PAGAMENTOS
        // =====================================

        for (const payment of salePayments) {
            const amount =
                payment.amountInCents;

            const refunded =
                payment.refundedAmountInCents;

            if (
                !sameId(payment.store, cashSession.store) ||

                !METHODS.includes(payment.method) ||

                payment.currency !== "BRL" ||

                !validAmount(amount) ||

                amount === 0 ||

                !validAmount(refunded) ||

                refunded > amount ||

                !payment.approvedAttempt ||

                !payment.approvedAt
            ) {
                fail(
                    `Pagamento inválido na venda #${saleId}.`
                );
            }

            const validStatus =
                (
                    payment.status === "approved" &&
                    refunded === 0
                ) ||
                (
                    payment.status === "refunded" &&
                    refunded === amount
                );

            if (!validStatus) {
                fail(
                    `Pagamento da venda #${saleId} está em revisão ou possui estorno incompatível.`
                );
            }

            const attemptId =
                String(payment.approvedAttempt);

            const attempt =
                attemptsById.get(attemptId);

            if (
                !attempt ||

                usedAttempts.has(attemptId) ||

                !sameId(attempt.payment, payment._id) ||

                attempt.environment !== "test" ||

                attempt.processingMode !== "manual" ||

                attempt.status !== payment.status ||

                attempt.currency !== "BRL" ||

                attempt.amountInCents !== amount ||

                attempt.refundedAmountInCents !== refunded
            ) {
                fail(
                    `Tentativa de pagamento da venda #${saleId} inconsistente.`
                );
            }

            usedAttempts.add(attemptId);

            const received =
                payment.receivedAmountInCents;

            const change =
                payment.changeInCents;

            if (
                !validAmount(received) ||

                !validAmount(change) ||

                received - change !== amount
            ) {
                fail(
                    `Valor recebido ou troco da venda #${saleId} inconsistente.`
                );
            }

            // =====================================
            // PAGAMENTO EM DINHEIRO
            // =====================================

            if (payment.method === "cash") {
                if (attempt.terminal) {
                    fail(
                        `Pagamento em dinheiro associado indevidamente a uma maquininha na venda #${saleId}.`
                    );
                }

                cashReceived = addAmounts(
                    cashReceived,
                    received
                );

                cashChange = addAmounts(
                    cashChange,
                    change
                );

                cashNet = addAmounts(
                    cashNet,
                    amount
                );

                cashRefund = addAmounts(
                    cashRefund,
                    refunded
                );

            } else {

                // =====================================
                // PAGAMENTO ELETRÔNICO
                // =====================================

                if (
                    received !== amount ||
                    change !== 0
                ) {
                    fail(
                        `Pagamento eletrônico incompatível na venda #${saleId}.`
                    );
                }

                const terminalId =
                    attempt.terminal
                        ? String(attempt.terminal)
                        : null;

                if (
                    ["credit", "debit"].includes(
                        payment.method
                    ) &&
                    !terminalId
                ) {
                    fail(
                        `Maquininha não identificada na venda #${saleId}.`
                    );
                }

                const key =
                    terminalKey(terminalId);

                if (!terminalGroups.has(key)) {
                    terminalGroups.set(
                        key,
                        {
                            terminalId,

                            names: new Set(),

                            operators: new Set(),

                            ...createTotals(),

                            methods: new Map(
                                ELECTRONIC_METHODS.map(
                                    method => [
                                        method,
                                        {
                                            method,
                                            ...createTotals()
                                        }
                                    ]
                                )
                            )
                        }
                    );
                }

                const group =
                    terminalGroups.get(key);

                const terminalName =
                    attempt.terminalSnapshot?.name;

                const terminalOperator =
                    attempt.terminalSnapshot?.operator;

                if (terminalName) {
                    group.names.add(
                        String(terminalName)
                    );
                }

                if (terminalOperator) {
                    group.operators.add(
                        String(terminalOperator)
                    );
                }

                addPayment(
                    group,
                    amount,
                    refunded
                );

                addPayment(
                    group.methods.get(payment.method),
                    amount,
                    refunded
                );
            }

            addPayment(
                methods.get(payment.method),
                amount,
                refunded
            );

            saleGross = addAmounts(
                saleGross,
                amount
            );

            saleRefund = addAmounts(
                saleRefund,
                refunded
            );
        }

        // =====================================
        // CONFERIR TOTAL DA VENDA
        // =====================================

        if (
            saleGross !== sale.totalInCents ||

            cashReceived !== sale.cashReceivedInCents ||

            cashChange !== sale.cashChangeInCents ||

            cashNet !== sale.cashNetInCents
        ) {
            fail(
                `Os pagamentos não correspondem aos totais da venda #${saleId}.`
            );
        }

        const cancellation =
            cancellationsBySale.get(
                String(sale._id)
            );

        validateCancellation({
            cancellation,
            sale,
            order,
            payments: salePayments,
            cashSession,
            cashRefund,
            totalRefund: saleRefund
        });

        if (cancellation) {
            cancelledSales += 1;
        }

        totalSales += 1;

        grossSales = addAmounts(
            grossSales,
            saleGross
        );

        refundedSales = addAmounts(
            refundedSales,
            saleRefund
        );
    }

    // =====================================
    // SANGRIAS E SUPRIMENTOS
    // =====================================

    let supplies = 0;
    let withdrawals = 0;
    let legacyMovementCount = 0;

    for (const movement of movements) {
        if (
            !belongsToSession(movement, cashSession) ||

            (
                movement.environment != null &&
                movement.environment !== "test"
            ) ||

            !validAmount(movement.amount) ||

            movement.amount === 0 ||

            !["supply", "withdrawal"].includes(
                movement.type
            )
        ) {
            fail(
                "Existe uma movimentação de caixa inconsistente."
            );
        }

        if (!movement.environment) {
            legacyMovementCount += 1;
        }

        if (movement.type === "supply") {
            supplies = addAmounts(
                supplies,
                movement.amount
            );

        } else {
            withdrawals = addAmounts(
                withdrawals,
                movement.amount
            );
        }
    }

    // =====================================
    // SALDO ESPERADO
    // =====================================

    const cashTotals =
        methods.get("cash");

    let expectedCash = openingCash;

    expectedCash = addAmounts(
        expectedCash,
        cashTotals.grossInCents
    );

    expectedCash = addAmounts(
        expectedCash,
        -cashTotals.refundedInCents
    );

    expectedCash = addAmounts(
        expectedCash,
        supplies
    );

    expectedCash = addAmounts(
        expectedCash,
        -withdrawals
    );

    // =====================================
    // ORGANIZAR MAQUININHAS
    // =====================================

    const terminals =
        Array.from(terminalGroups.values())
            .map(group => ({
                terminalId:
                    group.terminalId,

                terminalName:
                    Array.from(group.names)[0] ||
                    (
                        group.terminalId
                            ? "Maquininha sem nome registrado"
                            : "Pagamentos sem maquininha"
                    ),

                terminalNames:
                    Array.from(group.names),

                operators:
                    Array.from(group.operators),

                paymentCount:
                    group.paymentCount,

                grossInCents:
                    group.grossInCents,

                refundedInCents:
                    group.refundedInCents,

                netInCents:
                    group.netInCents,

                methods:
                    Array.from(group.methods.values())
            }))
            .sort((first, second) => {
                if (!first.terminalId) return 1;
                if (!second.terminalId) return -1;

                return first.terminalName.localeCompare(
                    second.terminalName,
                    "pt-BR"
                );
            });

    const paymentMethods =
        Array.from(methods.values());

    const sumMethods =
        emptyTotals(ELECTRONIC_FIELDS);

    const sumTerminals =
        emptyTotals(ELECTRONIC_FIELDS);

    for (const method of paymentMethods) {
        accumulate(
            sumMethods,
            method,
            ELECTRONIC_FIELDS
        );
    }

    for (const terminal of terminals) {
        accumulate(
            sumTerminals,
            terminal,
            ELECTRONIC_FIELDS
        );
    }

    // =====================================
    // CONCILIAÇÃO FINAL
    // =====================================

    if (
        sumMethods.grossInCents !== grossSales ||

        sumMethods.refundedInCents !== refundedSales ||

        sumMethods.netInCents !==
            grossSales - refundedSales ||

        sumTerminals.grossInCents !==
            sumMethods.grossInCents -
            cashTotals.grossInCents ||

        sumTerminals.refundedInCents !==
            sumMethods.refundedInCents -
            cashTotals.refundedInCents ||

        sumTerminals.netInCents !==
            sumMethods.netInCents -
            cashTotals.netInCents
    ) {
        fail(
            "Não foi possível conciliar os totais financeiros."
        );
    }

    return {
        cash: {
            openingCashInCents:
                openingCash,

            cashSalesInCents:
                cashTotals.grossInCents,

            cashRefundsInCents:
                cashTotals.refundedInCents,

            suppliesInCents:
                supplies,

            withdrawalsInCents:
                withdrawals,

            expectedCashInCents:
                expectedCash,

            movementCount:
                movements.length,

            legacyMovementCount
        },

        sales: {
            totalSales,
            cancelledSales,

            validSales:
                totalSales - cancelledSales,

            grossInCents:
                grossSales,

            refundedInCents:
                refundedSales,

            netInCents:
                grossSales - refundedSales
        },

        electronic: {
            ...sumTerminals,
            terminals
        },

        paymentMethods,

        warnings: [
            ...(
                expectedCash < 0
                    ? [
                        "O saldo esperado em dinheiro está negativo."
                    ]
                    : []
            ),

            ...(
                legacyMovementCount > 0
                    ? [
                        "Existem movimentações antigas sem identificação de ambiente."
                    ]
                    : []
            )
        ]
    };
}

// =====================================
// VALIDAÇÃO FINANCEIRA DO GRUPO
// =====================================

function validateFinancialTotals(record) {
    if (
        !record ||

        !ELECTRONIC_FIELDS.every(
            field => validAmount(record[field])
        ) ||

        record.grossInCents -
            record.refundedInCents !==
            record.netInCents
    ) {
        fail(
            "Total financeiro inconsistente."
        );
    }
}

function validateCashTotals(cash) {
    if (
        !cash ||

        !CASH_FIELDS.every(
            field =>
                Number.isSafeInteger(cash[field])
        )
    ) {
        fail(
            "Conferência de dinheiro inválida."
        );
    }

    for (const field of CASH_FIELDS) {
        if (
            field !== "expectedCashInCents" &&
            cash[field] < 0
        ) {
            fail(
                "Valor negativo inválido na conferência de dinheiro."
            );
        }
    }

    let expected =
        cash.openingCashInCents;

    expected = addAmounts(
        expected,
        cash.cashSalesInCents
    );

    expected = addAmounts(
        expected,
        -cash.cashRefundsInCents
    );

    expected = addAmounts(
        expected,
        cash.suppliesInCents
    );

    expected = addAmounts(
        expected,
        -cash.withdrawalsInCents
    );

    if (
        expected !== cash.expectedCashInCents ||

        cash.cashRefundsInCents >
            cash.cashSalesInCents ||

        cash.legacyMovementCount >
            cash.movementCount
    ) {
        fail(
            "Saldo esperado de dinheiro inconsistente."
        );
    }
}

function validateSalesTotals(sales) {
    validateFinancialTotals(sales);

    if (
        ![
            sales.totalSales,
            sales.cancelledSales,
            sales.validSales
        ].every(validAmount) ||

        addAmounts(
            sales.validSales,
            sales.cancelledSales
        ) !== sales.totalSales
    ) {
        fail(
            "Quantidade de vendas inconsistente."
        );
    }
}

function validatePreview(preview) {
    if (
        !preview ||

        !Array.isArray(preview.electronic?.terminals) ||

        !Array.isArray(preview.warnings)
    ) {
        fail(
            "Prévia de fechamento inválida."
        );
    }

    validateCashTotals(preview.cash);
    validateSalesTotals(preview.sales);
    validateFinancialTotals(preview.electronic);

    if (
        addAmounts(
            preview.cash.cashSalesInCents,
            preview.electronic.grossInCents
        ) !== preview.sales.grossInCents ||

        addAmounts(
            preview.cash.cashRefundsInCents,
            preview.electronic.refundedInCents
        ) !== preview.sales.refundedInCents
    ) {
        fail(
            "Os pagamentos não correspondem aos totais de vendas."
        );
    }

    const totals =
        emptyTotals(ELECTRONIC_FIELDS);

    const ids = new Set();

    for (const terminal of preview.electronic.terminals) {
        validateFinancialTotals(terminal);

        const id =
            terminal.terminalId === null
                ? null
                : String(terminal.terminalId);

        if (id !== null && !validId(id)) {
            fail(
                "Identificador de maquininha inválido."
            );
        }

        const key = terminalKey(id);

        if (ids.has(key)) {
            fail(
                "Maquininha duplicada na sessão."
            );
        }

        ids.add(key);

        if (
            !Array.isArray(terminal.methods) ||

            terminal.methods.length !==
                ELECTRONIC_METHODS.length
        ) {
            fail(
                "Formas de pagamento inconsistentes."
            );
        }

        const terminalTotals =
            emptyTotals(ELECTRONIC_FIELDS);

        for (const methodName of ELECTRONIC_METHODS) {
            const matches = terminal.methods.filter(
                item => item?.method === methodName
            );

            if (matches.length !== 1) {
                fail(
                    "Forma de pagamento duplicada ou ausente."
                );
            }

            validateFinancialTotals(matches[0]);

            accumulate(
                terminalTotals,
                matches[0],
                ELECTRONIC_FIELDS
            );
        }

        for (const field of ELECTRONIC_FIELDS) {
            if (
                terminalTotals[field] !==
                terminal[field]
            ) {
                fail(
                    "Total de maquininha inconsistente."
                );
            }
        }

        accumulate(
            totals,
            terminal,
            ELECTRONIC_FIELDS
        );
    }

    for (const field of ELECTRONIC_FIELDS) {
        if (
            totals[field] !==
            preview.electronic[field]
        ) {
            fail(
                "Total eletrônico da sessão inconsistente."
            );
        }
    }
}

// =====================================
// CONSULTAR SESSÕES ABERTAS DA UNIDADE
// =====================================

async function loadOpenSessions(storeId, session) {
    const cashSessions = await CashSession.find({
        store: storeId,
        status: "open"
    })
        .sort({
            openedAt: 1,
            _id: 1
        })
        .session(session)
        .lean();

    const registers = await CashRegister.find({
        store: storeId,

        _id: {
            $in: cashSessions.map(
                item => item.cashRegister
            )
        }
    })
        .select("name code store active")
        .session(session)
        .lean();

    const registerMap = new Map(
        registers.map(register => [
            String(register._id),
            register
        ])
    );

    const usedRegisters = new Set();

    return cashSessions.map(cashSession => {
        const registerId =
            String(cashSession.cashRegister);

        if (usedRegisters.has(registerId)) {
            fail(
                "Existe mais de uma sessão aberta no mesmo terminal."
            );
        }

        usedRegisters.add(registerId);

        const register =
            registerMap.get(registerId);

        if (!register || register.active !== true) {
            fail(
                "Existe uma sessão aberta vinculada a um terminal indisponível."
            );
        }

        const revision =
            cashSession.__v ?? 0;

        if (!validAmount(revision)) {
            fail(
                "Revisão da sessão de caixa inválida."
            );
        }

        if (
            !cashSession.openedAt ||

            !Number.isFinite(
                new Date(cashSession.openedAt).getTime()
            )
        ) {
            fail(
                "Data de abertura da sessão inválida."
            );
        }

        return {
            cashSession,
            register,
            revision
        };
    });
}

// =====================================
// AGRUPAR MAQUININHAS COMPARTILHADAS
// =====================================

function createConsolidatedTerminal(terminal) {
    return {
        terminalId:
            terminal.terminalId === null
                ? null
                : String(terminal.terminalId),

        terminalName:
            terminal.terminalName ||
            "Pagamentos sem maquininha",

        terminalNames:
            new Set(),

        ...emptyTotals(ELECTRONIC_FIELDS),

        methods:
            ELECTRONIC_METHODS.map(method => ({
                method,
                ...emptyTotals(ELECTRONIC_FIELDS)
            })),

        sources: []
    };
}

function accumulateTerminals(
    terminalMap,
    terminals,
    source
) {
    for (const terminal of terminals) {
        const id =
            terminal.terminalId === null
                ? null
                : String(terminal.terminalId);

        const key = terminalKey(id);

        if (!terminalMap.has(key)) {
            terminalMap.set(
                key,
                createConsolidatedTerminal(terminal)
            );
        }

        const target =
            terminalMap.get(key);

        if (
            typeof terminal.terminalName === "string" &&
            terminal.terminalName.trim()
        ) {
            target.terminalNames.add(
                terminal.terminalName
            );
        }

        if (Array.isArray(terminal.terminalNames)) {
            for (const name of terminal.terminalNames) {
                if (
                    typeof name === "string" &&
                    name.trim()
                ) {
                    target.terminalNames.add(name);
                }
            }
        }

        accumulate(
            target,
            terminal,
            ELECTRONIC_FIELDS
        );

        for (const method of terminal.methods) {
            const targetMethod =
                target.methods.find(
                    item => item.method === method.method
                );

            if (!targetMethod) {
                fail(
                    "Forma de pagamento não reconhecida."
                );
            }

            accumulate(
                targetMethod,
                method,
                ELECTRONIC_FIELDS
            );
        }

        target.sources.push({
            cashSessionId:
                source.cashSessionId,

            cashRegisterId:
                source.cashRegisterId,

            cashRegisterName:
                source.cashRegisterName,

            grossInCents:
                terminal.grossInCents,

            refundedInCents:
                terminal.refundedInCents,

            netInCents:
                terminal.netInCents,

            methods:
                terminal.methods.map(method => ({
                    method: method.method,

                    grossInCents:
                        method.grossInCents,

                    refundedInCents:
                        method.refundedInCents,

                    netInCents:
                        method.netInCents
                }))
        });
    }
}

// =====================================
// CONSOLIDAR GRUPO
// =====================================

function consolidateGroup(entries) {
    const cashTotals =
        emptyTotals(CASH_FIELDS);

    const salesTotals =
        emptyTotals(SALES_FIELDS);

    const electronicTotals =
        emptyTotals(ELECTRONIC_FIELDS);

    const terminalMap = new Map();
    const warnings = [];
    const sessionIds = new Set();

    for (const entry of entries) {
        if (
            sessionIds.has(entry.cashSessionId)
        ) {
            fail(
                "Sessão de caixa duplicada no grupo."
            );
        }

        sessionIds.add(entry.cashSessionId);

        const preview =
            entry.preview;

        validatePreview(preview);

        accumulate(
            cashTotals,
            preview.cash,
            CASH_FIELDS
        );

        accumulate(
            salesTotals,
            preview.sales,
            SALES_FIELDS
        );

        accumulate(
            electronicTotals,
            preview.electronic,
            ELECTRONIC_FIELDS
        );

        accumulateTerminals(
            terminalMap,
            preview.electronic.terminals,
            entry
        );

        for (const warning of preview.warnings) {
            warnings.push({
                cashSessionId:
                    entry.cashSessionId,

                cashRegisterName:
                    entry.cashRegisterName,

                message:
                    String(warning)
            });
        }
    }

    const terminals =
        Array.from(terminalMap.values())
            .map(terminal => ({
                ...terminal,

                terminalNames:
                    Array.from(terminal.terminalNames),

                shared:
                    terminal.terminalId !== null &&
                    terminal.sources.length > 1,

                sessionCount:
                    terminal.sources.length
            }))
            .sort((first, second) =>
                first.terminalName.localeCompare(
                    second.terminalName,
                    "pt-BR"
                ) ||

                terminalKey(first.terminalId)
                    .localeCompare(
                        terminalKey(second.terminalId)
                    )
            );

    const consolidated = {
        cash: cashTotals,

        sales: salesTotals,

        electronic: {
            ...electronicTotals,
            terminals
        },

        warnings
    };

    validatePreview(consolidated);

    return consolidated;
}

// =====================================
// CALCULAR PRÉVIA EM GRUPO
// =====================================

async function buildGroupClosingPreview(
    storeId,
    session
) {
    const openSessions =
        await loadOpenSessions(storeId, session);

    const entries = [];

    // Operações sequenciais dentro da transação.

    for (const item of openSessions) {
        const {
            cashSession,
            register,
            revision
        } = item;

        const preview =
            await buildClosingPreview(
                cashSession,
                session
            );

        entries.push({
            cashSessionId:
                String(cashSession._id),

            cashRegisterId:
                String(register._id),

            cashRegisterName:
                register.name,

            cashRegisterCode:
                register.code || null,

            openedAt:
                cashSession.openedAt,

            openedBy:
                cashSession.openedBy
                    ? String(cashSession.openedBy)
                    : null,

            revision,
            preview
        });
    }

    const consolidated =
        consolidateGroup(entries);

    const blockers = [];

    if (!entries.length) {
        blockers.push({
            code: "NO_OPEN_SESSIONS",

            message:
                "Nenhum caixa aberto nesta unidade."
        });
    }

    for (const entry of entries) {
        if (
            entry.preview.cash.legacyMovementCount > 0
        ) {
            blockers.push({
                code: "LEGACY_MOVEMENTS",

                cashSessionId:
                    entry.cashSessionId,

                cashRegisterName:
                    entry.cashRegisterName,

                message:
                    "Existem movimentações antigas que precisam ser revisadas."
            });
        }
    }

    return {
        sessionCount:
            entries.length,

        sessions:
            entries,

        totals: {
            cash:
                consolidated.cash,

            electronic:
                consolidated.electronic,

            sales:
                consolidated.sales
        },

        warnings:
            consolidated.warnings,

        blockers,

        canProceed:
            blockers.length === 0
    };
}

// =====================================
// CONFERÊNCIA ELETRÔNICA COMPARTILHADA
// =====================================

// A mesma função atende ao fechamento
// individual e ao fechamento em grupo.

function reconcileTerminals(
    expectedTerminals,
    countedTerminals,
    mode = "individual"
) {
    const prefix = errorPrefix(mode);

    const countedMap = new Map(
        countedTerminals.map(terminal => [
            terminalKey(terminal.terminalId),
            terminal
        ])
    );

    if (
        expectedTerminals.length !==
        countedTerminals.length
    ) {
        fail(
            "As maquininhas foram alteradas. Refaça a conferência.",
            409,
            `${prefix}_TERMINALS_CHANGED`
        );
    }

    let expectedTotal = 0;
    let countedTotal = 0;

    const terminals = expectedTerminals.map(expected => {
        const counted =
            countedMap.get(
                terminalKey(expected.terminalId)
            );

        if (!counted) {
            fail(
                "Existe uma maquininha sem conferência.",
                409,
                `${prefix}_TERMINALS_CHANGED`
            );
        }

        let expectedAmount = 0;
        let countedAmount = 0;

        const methods =
            ELECTRONIC_METHODS.map(method => {
                const expectedMethod =
                    expected.methods.find(
                        item => item.method === method
                    );

                const countedMethod =
                    counted.methods.find(
                        item => item.method === method
                    );

                if (
                    !expectedMethod ||

                    !countedMethod ||

                    !validAmount(expectedMethod.netInCents)
                ) {
                    fail(
                        "Conferência eletrônica inconsistente.",
                        409,
                        mode === "group"
                            ? "CASH_GROUP_FINANCIAL_ERROR"
                            : null
                    );
                }

                const expectedInCents =
                    expectedMethod.netInCents;

                const countedInCents =
                    countedMethod.countedInCents;

                expectedAmount = addAmounts(
                    expectedAmount,
                    expectedInCents
                );

                countedAmount = addAmounts(
                    countedAmount,
                    countedInCents
                );

                return {
                    method,
                    expectedInCents,
                    countedInCents,

                    differenceInCents:
                        addAmounts(
                            countedInCents,
                            -expectedInCents
                        )
                };
            });

        if (
            expectedAmount !== expected.netInCents
        ) {
            fail(
                "Total da maquininha inconsistente.",
                409,
                mode === "group"
                    ? "CASH_GROUP_FINANCIAL_ERROR"
                    : null
            );
        }

        expectedTotal = addAmounts(
            expectedTotal,
            expectedAmount
        );

        countedTotal = addAmounts(
            countedTotal,
            countedAmount
        );

        return {
            terminalId:
                expected.terminalId,

            terminalName:
                mode === "group"

                    ? expected.terminalName ||
                        "Pagamentos sem maquininha"

                    : expected.terminalName,

            methods,

            expectedInCents:
                expectedAmount,

            countedInCents:
                countedAmount,

            differenceInCents:
                addAmounts(
                    countedAmount,
                    -expectedAmount
                )
        };
    });

    return {
        terminals,

        expectedInCents:
            expectedTotal,

        countedInCents:
            countedTotal,

        differenceInCents:
            addAmounts(
                countedTotal,
                -expectedTotal
            )
    };
}

// =====================================
// CONFERIR DINHEIRO DO GRUPO
// =====================================

function reconcileGroupSessions(preview, input) {
    if (
        preview.sessions.length !== input.sessions.length
    ) {
        fail(
            "A quantidade de caixas abertos foi alterada. Atualize a conferência.",
            409,
            "CASH_GROUP_SESSIONS_CHANGED"
        );
    }

    const sessions = new Map(
        input.sessions.map(item => [
            item.cashSessionId,
            item
        ])
    );

    const entries = [];

    let expected = 0;
    let counted = 0;

    for (const entry of preview.sessions) {
        const informed =
            sessions.get(entry.cashSessionId);

        if (
            !informed ||

            informed.cashRegisterId !==
                entry.cashRegisterId ||

            informed.expectedRevision !== entry.revision
        ) {
            fail(
                "Uma sessão de caixa foi alterada. Refaça a conferência.",
                409,
                "CASH_GROUP_STALE_REVISION"
            );
        }

        const expectedInCents =
            entry.preview.cash.expectedCashInCents;

        const countedInCents =
            informed.cashCount.total;

        const differenceInCents =
            addAmounts(
                countedInCents,
                -expectedInCents
            );

        expected = addAmounts(
            expected,
            expectedInCents
        );

        counted = addAmounts(
            counted,
            countedInCents
        );

        entries.push({
            cashSessionId:
                entry.cashSessionId,

            cashRegisterId:
                entry.cashRegisterId,

            cashRegisterName:
                entry.cashRegisterName,

            cashRegisterCode:
                entry.cashRegisterCode,

            openedAt:
                entry.openedAt,

            openedBy:
                entry.openedBy,

            sessionRevision:
                entry.revision,

            cash: {
                denominations:
                    informed.cashCount.denominations,

                expectedInCents,
                countedInCents,
                differenceInCents
            },

            financialSnapshot:
                entry.preview
        });
    }

    if (
        expected !==
        preview.totals.cash.expectedCashInCents
    ) {
        fail(
            "O saldo consolidado de dinheiro está inconsistente.",
            409,
            "CASH_GROUP_FINANCIAL_ERROR"
        );
    }

    return {
        sessions:
            entries.sort(
                (first, second) =>
                    first.cashSessionId.localeCompare(
                        second.cashSessionId
                    )
            ),

        cash: {
            expectedInCents:
                expected,

            countedInCents:
                counted,

            differenceInCents:
                addAmounts(counted, -expected)
        }
    };
}

// =====================================
// SERIALIZAR FECHAMENTO INDIVIDUAL
// =====================================

function serializeClosing(record) {
    return {
        closingId:
            String(record._id),

        storeId:
            String(record.store),

        cashRegisterId:
            String(record.cashRegister),

        cashSessionId:
            String(record.cashSession),

        requestId:
            record.requestId,

        environment:
            record.environment,

        closingMode:
            record.closingMode,

        closedAt:
            record.closedAt,

        closedBy: {
            _id:
                String(record.closedBy),

            name:
                record.operatorName
        },

        cash:
            record.cash,

        electronic:
            record.electronic,

        differenceReason:
            record.differenceReason,

        closingNotes:
            record.closingNotes,

        financialSnapshot:
            record.financialSnapshot,

        status: "closed"
    };
}

// =====================================
// SERIALIZAR FECHAMENTO COLETIVO
// =====================================

function serializeGroup(record) {
    return {
        groupClosingId:
            String(record._id),

        storeId:
            String(record.store),

        storeName:
            record.storeName,

        requestId:
            record.requestId,

        environment:
            record.environment,

        closingMode:
            record.closingMode,

        status: "closed",

        closedAt:
            record.closedAt,

        closedBy: {
            _id:
                String(record.closedBy),

            name:
                record.operatorName
        },

        sessionCount:
            record.sessions.length,

        sessions:
            record.sessions,

        cash:
            record.cash,

        electronic:
            record.electronic,

        differenceReason:
            record.differenceReason || "",

        closingNotes:
            record.closingNotes || "",

        hasDifferences:
            record.hasDifferences,

        financialSnapshot:
            record.financialSnapshot
    };
}

// =====================================
// CONFERIR REPETIÇÃO INDIVIDUAL
// =====================================

function verifyRepeatedClosing(
    existing,
    req,
    user,
    requestHash
) {
    if (
        !sameId(
            existing.cashRegister,
            req.cashRegister._id
        ) ||

        !sameId(
            existing.cashSession,
            req.params.cashSessionId.toLowerCase()
        ) ||

        !sameId(
            existing.closedBy,
            user._id
        ) ||

        existing.requestHash !== requestHash ||

        existing.environment !== "test"
    ) {
        fail(
            "Este identificador já foi utilizado em outro fechamento.",
            409,
            "CASH_CLOSING_REQUEST_CONFLICT"
        );
    }
}

// =====================================
// VALIDAR PERSISTÊNCIA DAS CONTAGENS
// =====================================

function validSavedCash(
    saved,
    cash,
    closedBy,
    closedAt
) {
    if (
        !saved ||

        saved.status !== "closed" ||

        !sameId(saved.closedBy, closedBy) ||

        new Date(saved.closedAt).getTime() !==
            new Date(closedAt).getTime() ||

        saved.expectedCash !==
            cash.expectedInCents ||

        saved.cashDifference !==
            cash.differenceInCents ||

        saved.closingCount?.total !==
            cash.countedInCents ||

        !Array.isArray(saved.closingCount?.denominations) ||

        saved.closingCount.denominations.length !==
            DENOMINATIONS.length
    ) {
        return false;
    }

    const quantities = new Map(
        saved.closingCount.denominations.map(
            item => [
                item.value,
                item.quantity
            ]
        )
    );

    return (
        quantities.size === DENOMINATIONS.length &&

        cash.denominations.every(
            item =>
                quantities.get(item.value) ===
                item.quantity
        )
    );
}

function validateClosedSession(
    record,
    cash,
    user,
    closedAt,
    input
) {
    if (
        !validSavedCash(
            record,
            cash,
            user._id,
            closedAt
        ) ||

        (record.differenceReason || "") !==
            input.differenceReason ||

        (record.closingNotes || "") !==
            input.closingNotes
    ) {
        fail(
            "Não foi possível preservar o fechamento completo da sessão."
        );
    }
}

async function validateSavedGroupSessions(
    record,
    session
) {
    const records = await CashSession.find({
        _id: {
            $in: record.sessions.map(
                item => item.cashSessionId
            )
        },

        store:
            record.store
    })
        .session(session)
        .lean();

    const map = new Map(
        records.map(item => [
            String(item._id),
            item
        ])
    );

    for (const entry of record.sessions) {
        const saved =
            map.get(String(entry.cashSessionId));

        if (
            !saved ||

            !sameId(
                saved.cashRegister,
                entry.cashRegisterId
            ) ||

            !validSavedCash(
                saved,
                entry.cash,
                record.closedBy,
                record.closedAt
            )
        ) {
            fail(
                "O registro de fechamento está inconsistente com uma das sessões.",
                409,
                "CASH_GROUP_INCONSISTENT"
            );
        }
    }
}

// =====================================
// VERIFICAR FECHAMENTOS ANTERIORES
// =====================================

async function verifyNoPreviousClosing(
    entries,
    session
) {
    const ids = entries.map(
        item => item.cashSessionId
    );

    const individual = await CashClosing.exists({
        cashSession: {
            $in: ids
        }
    }).session(session);

    const group = await CashGroupClosing.exists({
        "sessions.cashSessionId": {
            $in: ids
        }
    }).session(session);

    if (individual || group) {
        fail(
            "Uma das sessões já possui registro de fechamento.",
            409,
            "CASH_GROUP_EXISTING_CLOSING"
        );
    }
}

// =====================================
// CAMPOS DE ENCERRAMENTO COMPARTILHADOS
// =====================================

function buildClosedSessionFields(
    user,
    closedAt,
    cash,
    differenceReason = "",
    closingNotes = ""
) {
    return {
        status: "closed",

        closedBy:
            user._id,

        closedAt,

        closingCount: {
            denominations:
                cash.denominations,

            total:
                cash.countedInCents
        },

        expectedCash:
            cash.expectedInCents,

        cashDifference:
            cash.differenceInCents,

        differenceReason,
        closingNotes
    };
}

// =====================================
// ENCERRAR SESSÕES DO GRUPO
// =====================================

async function closeGroupSessions(
    store,
    user,
    entries,
    closedAt,
    session
) {
    for (const entry of entries) {
        const result = await CashSession.updateOne(
            {
                _id:
                    entry.cashSessionId,

                store:
                    store._id,

                cashRegister:
                    entry.cashRegisterId,

                status: "open",

                ...revisionFilter(
                    entry.sessionRevision
                )
            },

            {
                $inc: {
                    __v: 1
                },

                $set:
                    buildClosedSessionFields(
                        user,
                        closedAt,
                        entry.cash
                    )
            },

            {
                session,
                runValidators: true,
                strict: "throw"
            }
        );

        if (result.modifiedCount !== 1) {
            fail(
                "Uma sessão foi alterada durante o fechamento.",
                409,
                "CASH_GROUP_STALE_REVISION"
            );
        }
    }
}

// =====================================
// TRATAMENTO DE ERROS COMPARTILHADO
// =====================================

function handleClosingError(
    res,
    error,
    mode,
    operation
) {
    const prefix =
        errorPrefix(mode);

    const preview =
        operation === "preview";

    const lookup =
        operation === "lookup";

    if (error.statusCode) {
        return res.status(
            error.statusCode
        ).json({
            message:
                error.message,

            ...(
                preview
                    ? {}
                    : {
                        code:
                            error.closingCode ||

                            (
                                mode === "individual" &&
                                operation === "close" &&
                                error.statusCode === 400

                                    ? "CASH_CLOSING_INVALID_INPUT"

                                    : `${prefix}_REJECTED`
                            )
                    }
            )
        });
    }

    if (
        operation === "close" &&
        error.code === 11000
    ) {
        return res.status(409).json({
            message:
                "Existe uma operação concorrente. Consulte o resultado antes de repetir.",

            code:
                `${prefix}_CONCURRENT_REQUEST`
        });
    }

    if (
        operation === "close" &&

        (
            error.name === "ValidationError" ||
            error.name === "StrictModeError"
        )
    ) {
        console.error(
            `[${prefix} VALIDATION]`,
            error.message
        );

        return res.status(409).json({
            message:
                "A estrutura dos registros não permite salvar o fechamento.",

            code:
                `${prefix}_SCHEMA_ERROR`
        });
    }

    console.error(
        `[${prefix} ${operation.toUpperCase()}]`,
        error.name,
        error.code || "",
        error.message
    );

    if (preview) {
        return res.status(503).json({
            message:
                mode === "group"
                    ? "Não foi possível calcular a conferência do grupo."
                    : "Não foi possível realizar a conferência do caixa."
        });
    }

    return res.status(503).json({
        message:
            lookup

                ? "Não foi possível consultar o fechamento."

                : "Não foi possível confirmar o fechamento. Consulte o resultado antes de repetir.",

        code:
            lookup

                ? `${prefix}_LOOKUP_UNAVAILABLE`

                : `${prefix}_UNKNOWN_RESULT`
    });
}

// =====================================
// CONTROLLER — PRÉVIA INDIVIDUAL
// =====================================

async function getClosingPreview(req, res) {
    res.set("Cache-Control", "no-store");

    try {
        const { cashSessionId } =
            req.params;

        if (!validId(cashSessionId)) {
            fail(
                "ID da sessão de caixa inválido.",
                400
            );
        }

        const result =
            await mongoose.connection.transaction(
                async session => {
                    const {
                        user,
                        store,
                        register
                    } = await verifyAccess(
                        req,
                        session
                    );

                    const cashSession =
                        await CashSession.findOne({
                            _id:
                                cashSessionId,

                            store:
                                store._id,

                            cashRegister:
                                register._id,

                            status: "open"
                        })
                            .session(session)
                            .lean();

                    if (!cashSession) {
                        fail(
                            "Não existe uma sessão aberta para este caixa."
                        );
                    }

                    const preview =
                        await buildClosingPreview(
                            cashSession,
                            session
                        );

                    return {
                        environment: "test",

                        calculatedAt:
                            new Date(),

                        store: {
                            _id:
                                String(store._id),

                            name:
                                store.name
                        },

                        cashRegister: {
                            _id:
                                String(register._id),

                            name:
                                register.name,

                            code:
                                register.code
                        },

                        cashSession: {
                            _id:
                                String(cashSession._id),

                            status:
                                cashSession.status,

                            openedAt:
                                cashSession.openedAt,

                            revision:
                                cashSession.__v ?? 0
                        },

                        operator: {
                            _id:
                                String(user._id),

                            name:
                                user.name
                        },

                        preview
                    };
                },

                TRANSACTION_OPTIONS
            );

        return res.json(result);

    } catch (error) {
        return handleClosingError(
            res,
            error,
            "individual",
            "preview"
        );
    }
}

// =====================================
// CONTROLLER — PRÉVIA DO GRUPO
// =====================================

async function getGroupClosingPreview(req, res) {
    res.set("Cache-Control", "no-store");

    try {
        const result =
            await mongoose.connection.transaction(
                async session => {
                    const {
                        user,
                        store
                    } = await verifyAccess(
                        req,
                        session,
                        "group"
                    );

                    const closingMode =
                        verifyClosingMode(
                            store,
                            "group"
                        );

                    const preview =
                        await buildGroupClosingPreview(
                            store._id,
                            session
                        );

                    return {
                        environment: "test",

                        closingMode: "group",

                        configuredClosingMode:
                            closingMode,

                        calculatedAt:
                            new Date(),

                        store: {
                            _id:
                                String(store._id),

                            name:
                                store.name,

                            code:
                                store.code || null
                        },

                        operator: {
                            _id:
                                String(user._id),

                            name:
                                user.name
                        },

                        preview
                    };
                },

                TRANSACTION_OPTIONS
            );

        return res.json(result);

    } catch (error) {
        return handleClosingError(
            res,
            error,
            "group",
            "preview"
        );
    }
}

// =====================================
// CONTROLLER — ENCERRAMENTO INDIVIDUAL
// =====================================

async function closeCashSession(req, res) {
    res.set("Cache-Control", "no-store");

    try {
        const { cashSessionId } =
            req.params;

        if (!validId(cashSessionId)) {
            rejectInput(
                "individual",
                "ID da sessão de caixa inválido."
            );
        }

        const input =
            normalizeIndividualInput(req.body);

        // Preservar exatamente a estrutura
        // original da geração do hash.

        const requestHash = hashInput({
            storeId:
                String(req.store._id),

            cashRegisterId:
                String(req.cashRegister._id),

            cashSessionId:
                cashSessionId.toLowerCase(),

            userId:
                String(req.currentUser._id),

            input
        });

        await ensureIndexes(CashClosing);

        const result =
            await mongoose.connection.transaction(
                async session => {
                    const {
                        user,
                        store,
                        register
                    } = await verifyAccess(
                        req,
                        session
                    );

                    // =====================================
                    // RECUPERAR OPERAÇÃO EXISTENTE
                    // =====================================

                    const existing =
                        await CashClosing.findOne({
                            store:
                                store._id,

                            requestId:
                                input.requestId
                        })
                            .session(session)
                            .lean();

                    if (existing) {
                        verifyRepeatedClosing(
                            existing,
                            req,
                            user,
                            requestHash
                        );

                        const closedSession =
                            await CashSession.findOne({
                                _id:
                                    cashSessionId,

                                store:
                                    store._id,

                                cashRegister:
                                    register._id,

                                status: "closed"
                            })
                                .session(session)
                                .lean();

                        if (!closedSession) {
                            fail(
                                "O fechamento existente precisa ser conferido."
                            );
                        }

                        return {
                            alreadyClosed: true,

                            closing:
                                serializeClosing(existing)
                        };
                    }

                    verifyClosingMode(
                        store,
                        "individual"
                    );

                    // =====================================
                    // BLOQUEAR SESSÃO PELA REVISÃO
                    // =====================================

                    const cashSession =
                        await CashSession.findOneAndUpdate(
                            {
                                _id:
                                    cashSessionId,

                                store:
                                    store._id,

                                cashRegister:
                                    register._id,

                                status: "open",

                                ...revisionFilter(
                                    input.expectedRevision
                                )
                            },

                            {
                                $inc: {
                                    __v: 1
                                }
                            },

                            {
                                session,
                                new: true,
                                timestamps: false
                            }
                        ).lean();

                    if (!cashSession) {
                        fail(
                            "O caixa foi alterado ou encerrado. Atualize a conferência antes de continuar.",
                            409,
                            "CASH_CLOSING_STALE_REVISION"
                        );
                    }

                    // =====================================
                    // RECALCULAR VALORES
                    // =====================================

                    const preview =
                        await buildClosingPreview(
                            cashSession,
                            session
                        );

                    if (
                        preview.cash.legacyMovementCount > 0
                    ) {
                        fail(
                            "Existem movimentações antigas que precisam ser conferidas antes do fechamento.",
                            409,
                            "CASH_CLOSING_LEGACY_MOVEMENTS"
                        );
                    }

                    const expectedCash =
                        preview.cash.expectedCashInCents;

                    const countedCash =
                        input.cashCount.total;

                    const cash = {
                        denominations:
                            input.cashCount.denominations,

                        expectedInCents:
                            expectedCash,

                        countedInCents:
                            countedCash,

                        differenceInCents:
                            addAmounts(
                                countedCash,
                                -expectedCash
                            )
                    };

                    const electronic =
                        reconcileTerminals(
                            preview.electronic.terminals,
                            input.terminals
                        );

                    if (
                        electronic.expectedInCents !==
                        preview.electronic.netInCents
                    ) {
                        fail(
                            "Conferência eletrônica não conciliada."
                        );
                    }

                    const closedAt =
                        new Date();

                    // =====================================
                    // SALVAR AUDITORIA
                    // =====================================

                    const [closing] =
                        await CashClosing.create(
                            [
                                {
                                    store:
                                        store._id,

                                    cashRegister:
                                        register._id,

                                    cashSession:
                                        cashSession._id,

                                    requestId:
                                        input.requestId,

                                    requestHash,

                                    environment:
                                        "test",

                                    closingMode:
                                        "individual",

                                    sessionRevision:
                                        input.expectedRevision,

                                    closedBy:
                                        user._id,

                                    operatorName:
                                        user.name ||
                                        String(user._id),

                                    closedAt,
                                    cash,
                                    electronic,

                                    differenceReason:
                                        input.differenceReason,

                                    closingNotes:
                                        input.closingNotes,

                                    financialSnapshot:
                                        preview
                                }
                            ],

                            {
                                session
                            }
                        );

                    // =====================================
                    // ENCERRAR SESSÃO
                    // =====================================

                    const updateResult =
                        await CashSession.updateOne(
                            {
                                _id:
                                    cashSession._id,

                                store:
                                    store._id,

                                cashRegister:
                                    register._id,

                                status: "open",

                                __v:
                                    cashSession.__v
                            },

                            {
                                $set:
                                    buildClosedSessionFields(
                                        user,
                                        closedAt,
                                        cash,
                                        input.differenceReason,
                                        input.closingNotes
                                    )
                            },

                            {
                                session,
                                runValidators: true,
                                strict: "throw"
                            }
                        );

                    if (
                        updateResult.modifiedCount !== 1
                    ) {
                        fail(
                            "Não foi possível encerrar a sessão."
                        );
                    }

                    const savedSession =
                        await CashSession.findById(
                            cashSession._id
                        )
                            .session(session)
                            .lean();

                    validateClosedSession(
                        savedSession,
                        cash,
                        user,
                        closedAt,
                        input
                    );

                    return {
                        alreadyClosed: false,

                        closing:
                            serializeClosing(
                                closing.toObject()
                            )
                    };
                },

                TRANSACTION_OPTIONS
            );

        return res.status(
            result.alreadyClosed
                ? 200
                : 201
        ).json({
            message:
                result.alreadyClosed
                    ? "Fechamento já registrado."
                    : "Caixa encerrado com sucesso.",

            ...result
        });

    } catch (error) {
        return handleClosingError(
            res,
            error,
            "individual",
            "close"
        );
    }
}

// =====================================
// CONTROLLER — ENCERRAMENTO EM GRUPO
// =====================================

async function closeCashGroup(req, res) {
    res.set("Cache-Control", "no-store");

    try {
        const input =
            normalizeGroupInput(req.body);

        await ensureIndexes(CashGroupClosing);

        const result =
            await mongoose.connection.transaction(
                async session => {
                    const {
                        user,
                        store
                    } = await verifyAccess(
                        req,
                        session,
                        "group"
                    );

                    // Preservar a estrutura original
                    // do hash do fechamento coletivo.

                    const requestHash = hashInput({
                        storeId:
                            String(store._id),

                        userId:
                            String(user._id),

                        input
                    });

                    // =====================================
                    // RECUPERAR OPERAÇÃO EXISTENTE
                    // =====================================

                    const existing =
                        await CashGroupClosing.findOne({
                            store:
                                store._id,

                            requestId:
                                input.requestId
                        })
                            .session(session)
                            .lean();

                    if (existing) {
                        if (
                            existing.requestHash !== requestHash ||

                            !sameId(existing.closedBy, user._id) ||

                            existing.environment !== "test"
                        ) {
                            fail(
                                "Este identificador já foi utilizado em outra operação.",
                                409,
                                "CASH_GROUP_REQUEST_CONFLICT"
                            );
                        }

                        await validateSavedGroupSessions(
                            existing,
                            session
                        );

                        return {
                            alreadyClosed: true,

                            groupClosing:
                                serializeGroup(existing)
                        };
                    }

                    verifyClosingMode(
                        store,
                        "group"
                    );

                    // =====================================
                    // RECALCULAR CONFERÊNCIA DO GRUPO
                    // =====================================

                    const preview =
                        await buildGroupClosingPreview(
                            store._id,
                            session
                        );

                    if (!preview.canProceed) {
                        fail(
                            "Existem bloqueios na conferência do grupo.",
                            409,
                            "CASH_GROUP_BLOCKED"
                        );
                    }

                    const reconciled =
                        reconcileGroupSessions(
                            preview,
                            input
                        );

                    const electronic =
                        reconcileTerminals(
                            preview.totals.electronic.terminals,

                            input.terminals,

                            "group"
                        );

                    if (
                        electronic.expectedInCents !==
                        preview.totals.electronic.netInCents
                    ) {
                        fail(
                            "Total eletrônico consolidado inconsistente.",
                            409,
                            "CASH_GROUP_FINANCIAL_ERROR"
                        );
                    }

                    await verifyNoPreviousClosing(
                        reconciled.sessions,
                        session
                    );

                    const closedAt =
                        new Date();

                    const hasDifferences =
                        reconciled.sessions.some(
                            item =>
                                item.cash.differenceInCents !== 0
                        ) ||

                        electronic.terminals.some(
                            terminal =>
                                terminal.methods.some(
                                    method =>
                                        method.differenceInCents !== 0
                                )
                        );

                    // =====================================
                    // ENCERRAR TODAS AS SESSÕES
                    // =====================================

                    await closeGroupSessions(
                        store,
                        user,
                        reconciled.sessions,
                        closedAt,
                        session
                    );

                    // =====================================
                    // SALVAR REGISTRO CONSOLIDADO
                    // =====================================

                    const [group] =
                        await CashGroupClosing.create(
                            [
                                {
                                    schemaVersion: 1,

                                    store:
                                        store._id,

                                    storeName:
                                        store.name,

                                    requestId:
                                        input.requestId,

                                    requestHash,

                                    environment:
                                        "test",

                                    closingMode:
                                        "group",

                                    closedBy:
                                        user._id,

                                    operatorName:
                                        user.name ||
                                        String(user._id),

                                    closedAt,

                                    sessions:
                                        reconciled.sessions,

                                    cash:
                                        reconciled.cash,

                                    electronic,

                                    differenceReason:
                                        input.differenceReason,

                                    closingNotes:
                                        input.closingNotes,

                                    hasDifferences,

                                    financialSnapshot: {
                                        ...preview.totals,

                                        warnings:
                                            preview.warnings
                                    }
                                }
                            ],

                            {
                                session
                            }
                        );

                    const saved =
                        await CashGroupClosing.findById(
                            group._id
                        )
                            .session(session)
                            .lean();

                    if (!saved) {
                        fail(
                            "Não foi possível confirmar o registro do grupo.",
                            409,
                            "CASH_GROUP_INCONSISTENT"
                        );
                    }

                    await validateSavedGroupSessions(
                        saved,
                        session
                    );

                    return {
                        alreadyClosed: false,

                        groupClosing:
                            serializeGroup(saved)
                    };
                },

                TRANSACTION_OPTIONS
            );

        return res.status(
            result.alreadyClosed
                ? 200
                : 201
        ).json({
            message:
                result.alreadyClosed
                    ? "Fechamento em grupo já registrado."
                    : "Grupo de caixas encerrado com sucesso.",

            ...result
        });

    } catch (error) {
        return handleClosingError(
            res,
            error,
            "group",
            "close"
        );
    }
}

// =====================================
// CONTROLLER — RECUPERAR INDIVIDUAL
// =====================================

async function getCashClosing(req, res) {
    res.set("Cache-Control", "no-store");

    try {
        const { cashSessionId } =
            req.params;

        if (!validId(cashSessionId)) {
            fail(
                "ID da sessão inválido.",
                400
            );
        }

        const closing =
            await mongoose.connection.transaction(
                async session => {
                    await verifyAccess(
                        req,
                        session
                    );

                    const record =
                        await CashClosing.findOne({
                            store:
                                req.store._id,

                            cashRegister:
                                req.cashRegister._id,

                            cashSession:
                                cashSessionId,

                            environment:
                                "test"
                        })
                            .session(session)
                            .lean();

                    if (!record) {
                        fail(
                            "Fechamento não localizado.",
                            404,
                            "CASH_CLOSING_NOT_FOUND"
                        );
                    }

                    const closedSession =
                        await CashSession.findOne({
                            _id:
                                cashSessionId,

                            store:
                                req.store._id,

                            cashRegister:
                                req.cashRegister._id,

                            status:
                                "closed"
                        })
                            .session(session)
                            .lean();

                    if (!closedSession) {
                        fail(
                            "O registro de fechamento precisa ser conferido.",
                            409,
                            "CASH_CLOSING_INCONSISTENT"
                        );
                    }

                    return serializeClosing(record);
                },

                TRANSACTION_OPTIONS
            );

        return res.json({
            closing
        });

    } catch (error) {
        return handleClosingError(
            res,
            error,
            "individual",
            "lookup"
        );
    }
}

// =====================================
// CONTROLLER — RECUPERAR GRUPO
// =====================================

async function getCashGroupClosing(req, res) {
    res.set("Cache-Control", "no-store");

    try {
        const { requestId } =
            req.params;

        if (!validRequestId(requestId)) {
            rejectInput(
                "group",
                "Identificador de operação inválido."
            );
        }

        const groupClosing =
            await mongoose.connection.transaction(
                async session => {
                    const { store } =
                        await verifyAccess(
                            req,
                            session,
                            "group"
                        );

                    const record =
                        await CashGroupClosing.findOne({
                            store:
                                store._id,

                            requestId:
                                requestId.toLowerCase(),

                            environment:
                                "test"
                        })
                            .session(session)
                            .lean();

                    if (!record) {
                        fail(
                            "Fechamento em grupo não localizado.",
                            404,
                            "CASH_GROUP_NOT_FOUND"
                        );
                    }

                    await validateSavedGroupSessions(
                        record,
                        session
                    );

                    return serializeGroup(record);
                },

                TRANSACTION_OPTIONS
            );

        return res.json({
            groupClosing
        });

    } catch (error) {
        return handleClosingError(
            res,
            error,
            "group",
            "lookup"
        );
    }
}

// =====================================
// EXPORTAR CONTROLLERS
// =====================================

module.exports = {
    // Configurações.

    resolveClosingMode,

    // Cálculos financeiros.

    buildClosingPreview,
    buildGroupClosingPreview,
    consolidateGroup,

    // Fechamento individual.

    getClosingPreview,
    closeCashSession,
    getCashClosing,

    // Fechamento coletivo.

    getGroupClosingPreview,
    closeCashGroup,
    getCashGroupClosing
};

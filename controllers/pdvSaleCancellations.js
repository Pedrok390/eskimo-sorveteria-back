
const mongoose = require("mongoose");

const Order = require("../models/orders");
const Payment = require("../models/payments");
const PaymentAttempt = require("../models/paymentAttempts");

const User = require("../models/users");
const Store = require("../models/stores");

const StoreProduct = require("../models/storeProducts");
const StockMovement = require("../models/stockMovements");

const PdvSale = require("../models/cash/pdvSales");
const CashSession = require("../models/cash/cashSessions");

const PdvSaleCancellation = require(
    "../models/cash/pdvSaleCancellations"
);

const moveStock = require("../utils/moveStock");

// =====================================
// CONFIGURAÇÕES
// =====================================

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

function sameId(first, second) {
    return String(first) === String(second);
}

function validId(value) {
    return typeof value === "string" &&
        /^[a-f0-9]{24}$/i.test(value);
}

function validAmount(value) {
    return Number.isSafeInteger(value) &&
        value >= 0;
}

function ensureIndexes() {
    if (!indexPromise) {
        indexPromise = PdvSaleCancellation
            .createIndexes()
            .catch(error => {
                indexPromise = null;
                throw error;
            });
    }

    return indexPromise;
}

// =====================================
// VALIDAR REQUISIÇÃO
// =====================================

function normalizeInput(body) {
    if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body)
    ) {
        fail("Dados do cancelamento inválidos.");
    }

    const allowed = [
        "reason",
        "refundConfirmed",
        "stockReturnConfirmed",
        "confirmedPaymentIds"
    ];

    if (
        Object.keys(body).some(
            key => !allowed.includes(key)
        )
    ) {
        fail("Campos não permitidos.");
    }

    const reason =
        typeof body.reason === "string"
            ? body.reason.trim()
            : "";

    if (
        reason.length < 3 ||
        reason.length > 500
    ) {
        fail(
            "Informe um motivo entre 3 e 500 caracteres."
        );
    }

    if (body.refundConfirmed !== true) {
        fail(
            "Confirme os estornos manuais."
        );
    }

    if (body.stockReturnConfirmed !== true) {
        fail(
            "Confirme que os produtos podem retornar ao estoque."
        );
    }

    let confirmedPaymentIds = null;

    if (body.confirmedPaymentIds !== undefined) {

        if (
            !Array.isArray(body.confirmedPaymentIds) ||
            !body.confirmedPaymentIds.length ||
            body.confirmedPaymentIds.length > 20 ||
            body.confirmedPaymentIds.some(
                value => !validId(value)
            )
        ) {
            fail(
                "Identificadores dos pagamentos inválidos."
            );
        }

        confirmedPaymentIds =
            body.confirmedPaymentIds.map(
                id => id.toLowerCase()
            );

        if (
            new Set(confirmedPaymentIds).size !==
            confirmedPaymentIds.length
        ) {
            fail(
                "Confirmações de pagamento duplicadas."
            );
        }
    }

    return {
        reason,
        confirmedPaymentIds,
        refundConfirmed: true,
        stockReturnConfirmed: true
    };
}

// =====================================
// AUTORIZAÇÃO DENTRO DA TRANSAÇÃO
// =====================================

async function verifyAccess(
    storeId,
    userId,
    session
) {
    const user = await User.findOne({
        _id: userId,
        active: true
    }).session(session);

    const store = await Store.findOne({
        _id: storeId,
        active: true
    }).session(session);

    const allowed = user && store && (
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

    if (!allowed) {
        fail(
            "Usuário sem permissão para cancelar vendas nesta unidade.",
            403
        );
    }
}

// =====================================
// VALIDAR VENDA ORIGINAL
// =====================================

const {
    buildFiscalCancellationStatus
} = require("../services/fiscal/nfceCancellationStatus");

function validateSale(order, sale) {
    if (
        !order ||
        !sale ||
        order.channel !== "store" ||
        order.paymentSchemaVersion !== 2 ||
        order.paymentEnvironment !== "test" ||
        sale.environment !== "test"
    ) {
        fail(
            "Esta venda não é compatível com o cancelamento atual.",
            409
        );
    }

    if (
        order.status !== "completed" ||
        order.paymentStatus !== "paid" ||
        sale.status !== "completed"
    ) {
        fail(
            "A venda não está em situação válida para cancelamento.",
            409
        );
    }

    if (

        buildFiscalCancellationStatus(
            order.fiscalDocument
        ).requiresFiscalReview

    ) {
        fail(
            "Vendas com documento fiscal emitido ou situação fiscal desconhecida exigem tratamento específico.",
            409
        );
    }

    if (
        order.stockReservation?.status !== "consumed"
    ) {
        fail(
            "A movimentação de estoque precisa ser conferida.",
            409
        );
    }

    if (
        !validAmount(sale.totalInCents) ||
        sale.totalInCents === 0 ||
        !Number.isFinite(order.total) ||
        Math.round(order.total * 100) !==
            sale.totalInCents
    ) {
        fail(
            "Valores originais da venda inconsistentes.",
            409
        );
    }
}

// =====================================
// VALIDAR CONFIRMAÇÕES INDIVIDUAIS
// =====================================

function validateConfirmations(
    payments,
    confirmedPaymentIds
) {
    // Compatibilidade temporária com o
    // formulário anterior, exclusivamente
    // para vendas com um pagamento em dinheiro.

    if (
        confirmedPaymentIds === null &&
        payments.length === 1 &&
        payments[0].method === "cash"
    ) {
        return;
    }

    if (
        !confirmedPaymentIds ||
        confirmedPaymentIds.length !==
            payments.length
    ) {
        fail(
            "Confirme individualmente todos os pagamentos da venda."
        );
    }

    const confirmed = new Set(
        confirmedPaymentIds
    );

    for (const payment of payments) {
        if (
            !confirmed.has(
                String(payment._id)
            )
        ) {
            fail(
                "Existe um pagamento sem confirmação de estorno."
            );
        }
    }
}

// =====================================
// VALIDAR PAGAMENTOS MANUAIS
// =====================================

async function validatePayments(
    order,
    sale,
    storeId,
    input,
    session
) {
    const payments = await Payment.find({
        order: order._id
    }).session(session);

    if (
        !payments.length ||
        payments.length > 20
    ) {
        fail(
            "Pagamentos da venda indisponíveis.",
            409
        );
    }

    validateConfirmations(
        payments,
        input.confirmedPaymentIds
    );

    let totalPaid = 0;
    let cashReceived = 0;
    let cashChange = 0;
    let cashNet = 0;

    const attempts = [];

    for (const payment of payments) {

        if (
            !sameId(payment.store, storeId) ||
            !METHODS.includes(payment.method) ||
            payment.status !== "approved" ||
            payment.currency !== "BRL" ||
            payment.refundedAmountInCents !== 0
        ) {
            fail(
                "Existe um pagamento incompatível com o cancelamento integral.",
                409
            );
        }

        if (
            !validAmount(payment.amountInCents) ||
            payment.amountInCents === 0 ||
            !validAmount(payment.receivedAmountInCents) ||
            !validAmount(payment.changeInCents)
        ) {
            fail(
                "Valores do pagamento inconsistentes.",
                409
            );
        }

        if (payment.method === "cash") {

            if (
                payment.receivedAmountInCents -
                    payment.changeInCents !==
                    payment.amountInCents
            ) {
                fail(
                    "Valores de dinheiro e troco inconsistentes.",
                    409
                );
            }

            cashReceived +=
                payment.receivedAmountInCents;

            cashChange +=
                payment.changeInCents;

            cashNet +=
                payment.amountInCents;

        } else {

            if (
                payment.changeInCents !== 0 ||
                payment.receivedAmountInCents !==
                    payment.amountInCents
            ) {
                fail(
                    "Pagamento eletrônico com valores inconsistentes.",
                    409
                );
            }
        }

        if (!payment.approvedAttempt) {
            fail(
                "Tentativa de pagamento não localizada.",
                409
            );
        }

        // Somente registros manuais do PDV.
        // Não cancelar pagamentos integrados.

        const attempt = await PaymentAttempt.findOne({
            _id: payment.approvedAttempt,

            payment: payment._id,

            provider: "manual",

            processingMode: "manual",

            environment: "test",

            status: "approved",

            active: false,

            refundedAmountInCents: 0,

            providerPaymentId: null
        }).session(session);

        if (
            !attempt ||
            attempt.currency !== "BRL" ||
            attempt.amountInCents !==
                payment.amountInCents
        ) {
            fail(
                "O registro do pagamento precisa ser conferido.",
                409
            );
        }

        if (
            payment.method === "cash" &&
            attempt.terminal
        ) {
            fail(
                "Pagamento em dinheiro com maquininha associada.",
                409
            );
        }

        totalPaid += payment.amountInCents;

        attempts.push(attempt);
    }

    // Conferir o total da venda e,
    // separadamente, os valores em dinheiro.

    if (
        !validAmount(totalPaid) ||
        !validAmount(cashReceived) ||
        !validAmount(cashChange) ||
        !validAmount(cashNet) ||
        totalPaid !== sale.totalInCents ||
        cashReceived !== sale.cashReceivedInCents ||
        cashChange !== sale.cashChangeInCents ||
        cashNet !== sale.cashNetInCents
    ) {
        fail(
            "Os pagamentos não correspondem ao total original.",
            409
        );
    }

    return {
        payments,
        attempts,
        cashRefundInCents: cashNet,

        electronicRefundInCents:
            totalPaid - cashNet
    };
}

// =====================================
// AGRUPAR PRODUTOS
// =====================================

function groupItems(items) {
    const grouped = new Map();

    for (const item of items) {

        if (
            !item.storeProduct ||
            !item.product ||
            !Number.isSafeInteger(item.quantity) ||
            item.quantity < 1
        ) {
            fail(
                "Produto da venda com dados de estoque inválidos.",
                409
            );
        }

        const key = String(item.storeProduct);

        const previous = grouped.get(key);

        if (
            previous &&
            !sameId(previous.product, item.product)
        ) {
            fail(
                "Identificação de produto inconsistente.",
                409
            );
        }

        const quantity =
            (previous?.quantity || 0) +
            item.quantity;

        if (!Number.isSafeInteger(quantity)) {
            fail(
                "Quantidade inválida.",
                409
            );
        }

        grouped.set(key, {
            storeProduct: item.storeProduct,
            product: item.product,
            quantity
        });
    }

    return grouped;
}

// =====================================
// VALIDAR MOVIMENTAÇÕES DE ESTOQUE
// =====================================

async function validateStock(
    order,
    storeId,
    session
) {
    if (
        !order.items?.length ||
        order.items.length > 200
    ) {
        fail(
            "Produtos da venda indisponíveis.",
            409
        );
    }

    const items = groupItems(order.items);

    const movements = await StockMovement.find({
        order: order._id
    }).session(session);

    if (
        !movements.length ||
        movements.some(
            movement =>
                !sameId(movement.store, storeId) ||
                movement.type !== "sale" ||
                movement.direction !== "out"
        )
    ) {
        fail(
            "Já existem devoluções ou movimentações que precisam ser conferidas.",
            409
        );
    }

    const originalMovements =
        groupItems(movements);

    if (items.size !== originalMovements.size) {
        fail(
            "A baixa original não corresponde aos produtos vendidos.",
            409
        );
    }

    for (const [key, item] of items) {

        const movement =
            originalMovements.get(key);

        if (
            !movement ||
            movement.quantity !== item.quantity ||
            !sameId(movement.product, item.product)
        ) {
            fail(
                "Quantidade original de estoque inconsistente.",
                409
            );
        }

        const storeProduct =
            await StoreProduct.findOne({
                _id: item.storeProduct,
                store: storeId,
                product: item.product
            }).session(session);

        if (!storeProduct) {
            fail(
                "Produto da unidade não localizado.",
                409
            );
        }
    }

    return [...items.values()];
}

// =====================================
// CRIAR REGISTROS DOS ESTORNOS
// =====================================

function buildRefunds(
    payments,
    attempts,
    now
) {
    return payments.map(
        (payment, index) => {

            const attempt = attempts[index];

            return {
                payment: payment._id,

                paymentAttempt: attempt._id,

                method: payment.method,

                amountInCents:
                    payment.amountInCents,

                processingMode: "manual",

                terminal:
                    attempt.terminal || null,

                terminalSnapshot: {
                    name:
                        attempt.terminalSnapshot?.name ||
                        null,

                    operator:
                        attempt.terminalSnapshot?.operator ||
                        null
                },

                installments:
                    attempt.card?.installments ??
                    null,

                confirmed: true,

                confirmedAt: now
            };
        }
    );
}

// =====================================
// SERIALIZAR CANCELAMENTO
// =====================================

function serializeCancellation(record) {

    // Compatibilidade com cancelamentos
    // realizados antes desta atualização.

    const cashRefundInCents =
        record.cashRefundInCents ??
        (
            record.refundMethod === "cash"
                ? record.refundInCents
                : null
        );

    const electronicRefundInCents =
        record.electronicRefundInCents ??
        (
            record.refundMethod === "cash"
                ? 0
                : null
        );

    return {
        cancellationId: String(record._id),

        schemaVersion:
            record.schemaVersion || 1,

        orderId: String(record.order),

        pdvSaleId: String(record.pdvSale),

        cashSessionId:
            String(record.cashSession),

        cancelledBy:
            String(record.cancelledBy),

        cancelledAt: record.createdAt,

        reason: record.reason,

        environment: record.environment,

        refundMethod: record.refundMethod,

        refundInCents:
            record.refundInCents,

        cashRefundInCents,

        electronicRefundInCents,

        refunds: Array.isArray(record.refunds)
            ? record.refunds.map(refund => ({
                paymentId:
                    String(refund.payment),

                method: refund.method,

                amountInCents:
                    refund.amountInCents,

                processingMode:
                    refund.processingMode,

                terminalId:
                    refund.terminal
                        ? String(refund.terminal)
                        : null,

                terminalName:
                    refund.terminalSnapshot?.name ||
                    null,

                terminalOperator:
                    refund.terminalSnapshot?.operator ||
                    null,

                installments:
                    refund.installments ?? null,

                confirmed:
                    refund.confirmed,

                confirmedAt:
                    refund.confirmedAt
            }))
            : null,

        returnedItems:
            record.returnedItems.map(item => ({
                productId:
                    String(item.product),

                storeProductId:
                    String(item.storeProduct),

                quantity: item.quantity
            })),

        status: "cancelled"
    };
}

// =====================================
// ATUALIZAR REGISTROS FINANCEIROS
// =====================================

async function registerRefunds({
    order,
    storeId,
    payments,
    attempts,
    session
}) {
    for (let i = 0; i < payments.length; i++) {

        const payment = payments[i];

        const attempt = attempts[i];

        const updatedPayment =
            await Payment.updateOne(
                {
                    _id: payment._id,

                    store: storeId,

                    order: order._id,

                    status: "approved",

                    refundedAmountInCents: 0
                },
                {
                    $set: {
                        status: "refunded",

                        refundedAmountInCents:
                            payment.amountInCents
                    }
                },
                {
                    session,
                    runValidators: true
                }
            );

        if (
            updatedPayment.modifiedCount !== 1
        ) {
            fail(
                "O pagamento foi alterado durante o cancelamento.",
                409
            );
        }

        const updatedAttempt =
            await PaymentAttempt.updateOne(
                {
                    _id: attempt._id,

                    payment: payment._id,

                    provider: "manual",

                    processingMode: "manual",

                    environment: "test",

                    status: "approved",

                    refundedAmountInCents: 0
                },
                {
                    $set: {
                        status: "refunded",

                        providerStatus:
                            "manual_refunded",

                        refundedAmountInCents:
                            payment.amountInCents,

                        active: false
                    }
                },
                {
                    session,
                    runValidators: true
                }
            );

        if (
            updatedAttempt.modifiedCount !== 1
        ) {
            fail(
                "O registro financeiro foi alterado durante o cancelamento.",
                409
            );
        }
    }
}

// =====================================
// CANCELAR VENDA
// =====================================

async function cancelPdvSale(req, res) {

    res.set("Cache-Control", "no-store");

    try {

        const { orderId } = req.params;

        if (!validId(orderId)) {
            fail(
                "Identificador da venda inválido."
            );
        }

        if (
            !["owner", "employee"].includes(
                req.currentUser?.role
            )
        ) {
            fail(
                "Usuário sem permissão para cancelar vendas.",
                403
            );
        }

        const input = normalizeInput(req.body);

        const storeId = req.store._id;

        const userId = req.currentUser._id;

        await ensureIndexes();

        // =====================================
        // TRANSAÇÃO ATÔMICA
        // =====================================

        const result =
            await mongoose.connection.transaction(
                async session => {

                    await verifyAccess(
                        storeId,
                        userId,
                        session
                    );

                    // =====================================
                    // PROTEGER CONTRA DUPLICIDADE
                    // =====================================

                    const existing =
                        await PdvSaleCancellation.findOne({
                            store: storeId,
                            order: orderId
                        }).session(session);

                    if (existing) {
                        return {
                            alreadyCancelled: true,

                            cancellation:
                                serializeCancellation(
                                    existing
                                )
                        };
                    }

                    // =====================================
                    // BUSCAR VENDA
                    // =====================================

                    const order =

                        await Order.findOne({

                            _id: orderId,

                            store: storeId

                        }).session(session).lean();

                    if (!order) {
                        fail(
                            "Venda não localizada.",
                            404
                        );
                    }

                    const sale =
                        await PdvSale.findOne({
                            store: storeId,
                            order: order._id
                        }).session(session);

                    validateSale(order, sale);

                    // =====================================
                    // BLOQUEAR SESSÃO DE CAIXA
                    // =====================================

                    const cashSession =
                        await CashSession.findOneAndUpdate(
                            {
                                _id: sale.cashSession,

                                store: storeId,

                                cashRegister:
                                    sale.cashRegister,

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
                            "O caixa original está encerrado ou indisponível.",
                            409
                        );
                    }

                    // =====================================
                    // VALIDAR PAGAMENTOS
                    // =====================================

                    const {
                        payments,
                        attempts,
                        cashRefundInCents,
                        electronicRefundInCents
                    } = await validatePayments(
                        order,
                        sale,
                        storeId,
                        input,
                        session
                    );

                    // =====================================
                    // VALIDAR ESTOQUE
                    // =====================================

                    const returnedItems =
                        await validateStock(
                            order,
                            storeId,
                            session
                        );

                    const now = new Date();

                    const refunds =
                        buildRefunds(
                            payments,
                            attempts,
                            now
                        );

                    const methods = [
                        ...new Set(
                            refunds.map(
                                refund => refund.method
                            )
                        )
                    ];

                    const refundMethod =
                        methods.length === 1
                            ? methods[0]
                            : "mixed";

                    // =====================================
                    // ATUALIZAR VENDA
                    // =====================================

                    const updatedOrder =
                        await Order.updateOne(
                            {
                                _id: order._id,

                                store: storeId,

                                status: "completed",

                                paymentStatus: "paid",

                                "stockReservation.status":
                                    "consumed"
                            },
                            {
                                $set: {
                                    status: "cancelled",

                                    paymentStatus:
                                        "refunded",

                                    "stockReservation.status":
                                        "released",

                                    "stockReservation.releasedAt":
                                        now
                                },

                                $inc: {
                                    paymentRevision: 1
                                }
                            },
                            {
                                session,
                                runValidators: true
                            }
                        );

                    if (
                        updatedOrder.modifiedCount !== 1
                    ) {
                        fail(
                            "A venda foi alterada por outra operação.",
                            409
                        );
                    }

                    // =====================================
                    // DEVOLVER PRODUTOS
                    // =====================================

                    for (const item of returnedItems) {

                        await moveStock({
                            storeProductId:
                                item.storeProduct,

                            type: "return",

                            direction: "in",

                            quantity: item.quantity,

                            reason:
                                `Cancelamento PDV ${order._id}`,

                            order: order._id,

                            employee: userId,

                            session
                        });
                    }

                    // =====================================
                    // REGISTRAR ESTORNOS MANUAIS
                    // =====================================

                    await registerRefunds({
                        order,
                        storeId,
                        payments,
                        attempts,
                        session
                    });

                    // =====================================
                    // REGISTRAR AUDITORIA
                    // =====================================

                    const [cancellation] =
                        await PdvSaleCancellation.create(
                            [
                                {
                                    schemaVersion: 2,

                                    store: storeId,

                                    pdvSale: sale._id,

                                    order: order._id,

                                    cashRegister:
                                        sale.cashRegister,

                                    cashSession:
                                        sale.cashSession,

                                    cancelledBy:
                                        userId,

                                    reason:
                                        input.reason,

                                    environment: "test",

                                    refundMethod,

                                    refundInCents:
                                        sale.totalInCents,

                                    cashRefundInCents,

                                    electronicRefundInCents,

                                    refunds,

                                    returnedItems,

                                    payments:
                                        payments.map(
                                            payment =>
                                                payment._id
                                        ),

                                    refundConfirmed:
                                        input.refundConfirmed,

                                    stockReturnConfirmed:
                                        input.stockReturnConfirmed
                                }
                            ],
                            {
                                session
                            }
                        );

                    return {
                        alreadyCancelled: false,

                        cancellation:
                            serializeCancellation(
                                cancellation
                            )
                    };
                },
                {
                    readConcern: {
                        level: "snapshot"
                    },

                    writeConcern: {
                        w: "majority"
                    }
                }
            );

        return res.status(
            result.alreadyCancelled ? 200 : 201
        ).json({
            message: result.alreadyCancelled
                ? "Venda já cancelada."
                : "Venda cancelada com sucesso.",

            ...result
        });

    } catch (error) {

        if (error.statusCode) {
            return res.status(
                error.statusCode
            ).json({
                message: error.message
            });
        }

        if (error.code === 11000) {
            return res.status(409).json({
                message:
                    "Operação concorrente. Consulte novamente a venda."
            });
        }

        console.error(
            "[PDV CANCELLATION]",
            error.name,
            error.code || ""
        );

        return res.status(503).json({
            message:
                "Não foi possível confirmar o cancelamento. Consulte a situação da venda antes de repetir a operação."
        });
    }
}

// =====================================
// EXPORTAR CONTROLLER
// =====================================

module.exports = {
    cancelPdvSale
};

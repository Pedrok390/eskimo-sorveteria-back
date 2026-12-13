const { isApprovalEnvironment } = require("../config/environment");


const mongoose = require("mongoose");

const Order = require("../models/orders");
const Payment = require("../models/payments");
const PaymentAttempt = require("../models/paymentAttempts");
const User = require("../models/users");

const CashRegister = require(
    "../models/cash/cashRegister"
);

const CashSession = require(
    "../models/cash/cashSessions"
);

const PdvSale = require(
    "../models/cash/pdvSales"
);

// =====================================
// FUNÇÕES AUXILIARES
// =====================================

function fail(message, statusCode = 400) {
    throw Object.assign(
        new Error(message),
        { statusCode }
    );
}

function toCents(value) {
    const cents = Math.round(value * 100);

    if (
        typeof value !== "number" ||
        !Number.isSafeInteger(cents) ||
        cents < 0 ||
        Math.abs(value * 100 - cents) > 0.000001
    ) {
        fail(
            "Valor monetário inconsistente no pedido",
            409
        );
    }

    return cents;
}

function validAmount(value) {
    return Number.isSafeInteger(value) &&
        value >= 0;
}

// =====================================
// SERIALIZAR PRODUTOS
// =====================================

function serializeItems(order) {
    if (
        !Array.isArray(order.items) ||
        !order.items.length
    ) {
        fail(
            "Pedido sem produtos registrados",
            409
        );
    }

    return order.items.map(item => {
        const originalUnitPriceInCents =
            toCents(item.originalUnitPrice);

        const unitPriceInCents =
            toCents(item.unitPrice);

        const subtotalInCents =
            toCents(item.subtotal);

        if (
            !Number.isSafeInteger(item.quantity) ||
            item.quantity < 1 ||
            unitPriceInCents > originalUnitPriceInCents ||
            subtotalInCents !==
                unitPriceInCents * item.quantity
        ) {
            fail(
                "Item do pedido inconsistente",
                409
            );
        }

        return {
            productId: String(item.product),

            name: item.name,

            category: item.category || "",

            quantity: item.quantity,

            originalUnitPriceInCents,

            unitPriceInCents,

            subtotalInCents,

            promotionName:
                item.promotion?.name || null
        };
    });
}

// =====================================
// SERIALIZAR PAGAMENTOS
// =====================================

function serializePayments(payments, attempts) {
    const attemptMap = new Map(
        attempts.map(attempt => [
            String(attempt._id),
            attempt
        ])
    );

    return payments.map(payment => {
        const attempt = attemptMap.get(
            String(payment.approvedAttempt)
        );

        if (
            payment.status !== "approved" ||
            payment.refundedAmountInCents !== 0 ||
            !attempt ||
            attempt.status !== "approved" ||
            attempt.active !== false ||
            attempt.processingMode !== "manual" ||
            attempt.provider !== "manual" ||
            attempt.environment !== "test" ||
            String(attempt.payment) !==
                String(payment._id) ||
            attempt.amountInCents !==
                payment.amountInCents ||
            !validAmount(payment.amountInCents) ||
            payment.amountInCents === 0 ||
            !validAmount(payment.receivedAmountInCents) ||
            !validAmount(payment.changeInCents) ||
            payment.receivedAmountInCents -
                payment.changeInCents !==
                payment.amountInCents ||
            (
                payment.method !== "cash" &&
                payment.changeInCents !== 0
            )
        ) {
            fail(
                "Pagamento inconsistente. Verifique a venda.",
                409
            );
        }

        return {
            method: payment.method,

            amountInCents:
                payment.amountInCents,

            receivedInCents:
                payment.receivedAmountInCents,

            changeInCents:
                payment.changeInCents,

            terminalName:
                attempt.terminalSnapshot?.name || null,

            terminalOperator:
                attempt.terminalSnapshot?.operator || null,

            installments:
                attempt.card?.installments ?? null,

            processingMode:
                "manual"
        };
    });
}

// =====================================
// CONFERIR TOTAIS DO COMPROVANTE
// =====================================

function validateReceipt({
    sale,
    items,
    payments,
    originalSubtotalInCents,
    discountInCents,
    manualDiscountInCents = 0,
    manualSurchargeInCents = 0,
    totalInCents
}) {
    const itemsTotal = items.reduce(
        (sum, item) =>
            sum + item.subtotalInCents,
        0
    );

    const originalItemsTotal = items.reduce(
        (sum, item) =>
            sum +
            item.originalUnitPriceInCents *
            item.quantity,
        0
    );

    const paymentsTotal = payments.reduce(
        (sum, payment) =>
            sum + payment.amountInCents,
        0
    );

    const cashPayments = payments.filter(
        payment => payment.method === "cash"
    );

    const cashReceived = cashPayments.reduce(
        (sum, payment) =>
            sum + payment.receivedInCents,
        0
    );

    const cashChange = cashPayments.reduce(
        (sum, payment) =>
            sum + payment.changeInCents,
        0
    );

    const cashNet = cashPayments.reduce(
        (sum, payment) =>
            sum + payment.amountInCents,
        0
    );

    if (
        !payments.length ||

        itemsTotal -
            manualDiscountInCents +
            manualSurchargeInCents !== totalInCents ||

        originalItemsTotal !==
            originalSubtotalInCents ||

        originalSubtotalInCents -
            discountInCents -
            manualDiscountInCents +
            manualSurchargeInCents !== totalInCents ||

        paymentsTotal !== totalInCents ||

        sale.totalInCents !== totalInCents ||

        sale.cashReceivedInCents !== cashReceived ||

        sale.cashChangeInCents !== cashChange ||

        sale.cashNetInCents !== cashNet
    ) {
        fail(
            "Os valores do comprovante estão inconsistentes",
            409
        );
    }
}

// =====================================
// CONSULTAR ÚLTIMA VENDA DO CAIXA
// =====================================

async function getLastPdvReceipt(req, res, next) {
    try {
        // Impedir a utilização desta versão
        // de testes no banco principal.

        if (
            !isApprovalEnvironment(mongoose.connection, "PDV_TEST_ENABLED")
        ) {
            fail(
                "Comprovantes indisponíveis neste ambiente",
                503
            );
        }

        const {
            cashRegisterId,
            cashSessionId
        } = req.params;

        const storeId = req.store._id;

        if (
            !mongoose.isValidObjectId(cashRegisterId) ||
            !mongoose.isValidObjectId(cashSessionId)
        ) {
            fail("Caixa ou sessão inválidos");
        }

        // =====================================
        // VALIDAR CAIXA
        // =====================================

        const register = await CashRegister.findOne({
            _id: cashRegisterId,

            store: storeId,

            active: true
        })
            .select("_id name code")
            .lean();

        if (!register) {
            fail(
                "Caixa indisponível nesta unidade",
                404
            );
        }

        // =====================================
        // VALIDAR SESSÃO
        // =====================================

        const session = await CashSession.findOne({
            _id: cashSessionId,

            store: storeId,

            cashRegister: register._id,

            status: "open"
        })
            .select("_id openedAt")
            .lean();

        if (!session) {
            fail(
                "A sessão de caixa não está aberta",
                409
            );
        }

        // =====================================
        // BUSCAR ÚLTIMA VENDA CONFIRMADA
        // =====================================

        const sale = await PdvSale.findOne({
            store: storeId,

            cashRegister: register._id,

            cashSession: session._id,

            environment: "test",

            status: "completed"
        })
            .sort({
                createdAt: -1,
                _id: -1
            })
            .lean();

        if (!sale) {
            fail(
                "Nenhuma venda registrada nesta sessão de caixa",
                404
            );
        }

        // =====================================
        // CONSULTAR PEDIDO E PAGAMENTOS
        // =====================================

        const [
            order,
            paymentDocuments,
            employee
        ] = await Promise.all([

            Order.findOne({
                _id: sale.order,

                store: storeId,

                channel: "store",

                paymentSchemaVersion: 2,

                paymentEnvironment: "test",

                paymentStatus: "paid",

                status: "completed",

                "stockReservation.status":
                    "consumed"
            })
                .select(
                    "items total originalSubtotal " +
                    "promotionDiscount fiscalDocument " +
                    "manualDiscount.amount manualSurcharge.amount " +
                    "createdAt employee"
                )
                .lean(),

            Payment.find({
                order: sale.order,

                store: storeId
            })
                .select(
                    "method amountInCents " +
                    "receivedAmountInCents changeInCents " +
                    "status approvedAttempt " +
                    "refundedAmountInCents"
                )
                .sort({
                    createdAt: 1,
                    _id: 1
                })
                .lean(),

            User.findById(sale.employee)
                .select("name")
                .lean()

        ]);

        if (
            !order ||
            String(order.employee) !==
                String(sale.employee)
        ) {
            fail(
                "Pedido associado à venda está inconsistente",
                409
            );
        }

        const attemptIds = paymentDocuments
            .map(payment =>
                payment.approvedAttempt
            )
            .filter(Boolean);

        const attempts = await PaymentAttempt.find({
            _id: {
                $in: attemptIds
            }
        })
            .select(
                "payment amountInCents status " +
                "active provider environment " +
                "processingMode terminalSnapshot " +
                "card.installments"
            )
            .lean();

        // =====================================
        // MONTAR COMPROVANTE
        // =====================================

        const items = serializeItems(order);

        const payments = serializePayments(
            paymentDocuments,
            attempts
        );

        const totalInCents =
            toCents(order.total);

        const originalSubtotalInCents =
            toCents(order.originalSubtotal);

        const discountInCents =
            toCents(order.promotionDiscount);

        const manualDiscountInCents =
            toCents(order.manualDiscount?.amount ?? 0);

        const manualSurchargeInCents =
            toCents(order.manualSurcharge?.amount ?? 0);

        validateReceipt({
            sale,
            items,
            payments,
            originalSubtotalInCents,
            discountInCents,
            manualDiscountInCents,
            manualSurchargeInCents,
            totalInCents
        });

        const receipt = {
            saleId: String(sale._id),

            orderId: String(order._id),

            requestId: sale.requestId,

            environment: "test",

            createdAt: sale.createdAt,

            store: {
                _id: String(storeId),

                name: req.store.name
            },

            cashRegister: {
                _id: String(register._id),

                name: register.name,

                code: register.code
            },

            cashSessionId:
                String(session._id),

            employee: {
                _id: String(sale.employee),

                name:
                    employee?.name ||
                    "Operador não identificado"
            },

            items,

            payments,

            totals: {
                originalSubtotalInCents,

                discountInCents,

                manualDiscountInCents,

                manualSurchargeInCents,

                totalInCents,

                cashReceivedInCents:
                    sale.cashReceivedInCents,

                cashChangeInCents:
                    sale.cashChangeInCents,

                cashNetInCents:
                    sale.cashNetInCents
            },

            fiscal: {
                requested:
                    sale.saleType === "fiscal",

                issued:
                    order.fiscalDocument?.issued === true,

                documentNumber:
                    order.fiscalDocument?.number || null
            },

            documentType:
                "non_fiscal_receipt"
        };

        // Evitar que o navegador reutilize
        // um comprovante desatualizado.

        res.set(
            "Cache-Control",
            "no-store"
        );

        return res.json({
            receipt
        });

    } catch (error) {

        if (error.statusCode) {
            return res
                .status(error.statusCode)
                .json({
                    message: error.message
                });
        }

        return next(error);
    }
}

module.exports = {
    getLastPdvReceipt
};

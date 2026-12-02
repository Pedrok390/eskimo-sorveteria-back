
require("dotenv").config();

const mongoose = require("mongoose");

const {
    setTimeout: sleep
} = require("node:timers/promises");

const Order = require("../models/orders");
const Payment = require("../models/payments");
const PaymentAttempt = require("../models/paymentAttempts");

const {
    recoverIntegratedPayment
} = require(
    "../services/payments/paymentRecoveryService"
);

const {
    ensureValidDeliveryQuote
} = require(
    "../services/orders/deliveryQuoteService"
);

const {
    finalizePaidOrder
} = require(
    "../services/orders/orderFinalizationService"
);

const POLLING_INTERVAL = 60000;
const REQUEST_INTERVAL = 1000;

let stopping = false;

// =====================================
// ENCERRAMENTO SEGURO
// =====================================

process.on("SIGINT", () => {
    stopping = true;
});

process.on("SIGTERM", () => {
    stopping = true;
});

// =====================================
// VALIDAR AMBIENTE
// =====================================

function validateConfiguration() {
    const storeId =
        process.env.MP_TEST_STORE_ID;

    if (
        process.env.PAYMENTS_V2_ENABLED !== "true" ||

        !process.env.MONGODB_URI ||

        !process.env.MP_TEST_ACCESS_TOKEN ||

        !process.env.MP_TEST_MERCHANT_ACCOUNT ||

        !mongoose.isValidObjectId(storeId) ||

        !/^\d+$/.test(
            process.env.MP_TEST_COLLECTOR_ID || ""
        )
    ) {
        throw new Error(
            "Reconciliação de pagamentos indisponível"
        );
    }

    return storeId;
}

// =====================================
// FINALIZAR PEDIDO PAGO
// =====================================

async function finalizeRecoveredOrder(order) {
    if (
        order.paymentStatus !== "paid" ||

        order.status !== "pending" ||

        order.stockReservation?.status !== "reserved"
    ) {
        return "not_ready";
    }

    // Renovar automaticamente o frete,
    // mesmo quando o valor tiver mudado.

    const quote =
        await ensureValidDeliveryQuote({
            orderId: order._id,
            storeId: order.store
        });

    if (quote.status === "needs_review") {
        return "delivery_review";
    }

    await finalizePaidOrder({
        orderId: order._id,
        storeId: order.store
    });

    return "finalized";
}

// =====================================
// RECONCILIAR UM PEDIDO
// =====================================

async function reconcileOrder(order) {
    const payments = await Payment.find({
        order: order._id,
        store: order.store
    }).limit(2);

    if (payments.length === 0) {
        return "payment_not_created";
    }

    if (
        payments.length !== 1 ||
        payments[0].method !== "pix"
    ) {
        return "financial_structure_review";
    }

    const payment = payments[0];

    const attempts = await PaymentAttempt.find({
        payment: payment._id
    }).limit(2);

    if (attempts.length === 0) {
        return "attempt_not_created";
    }

    if (attempts.length !== 1) {
        return "attempt_structure_review";
    }

    const attempt = attempts[0];

    // VALIDAR OPERADORA E AMBIENTE.

    if (
        attempt.provider !== "mercado_pago" ||

        attempt.processingMode !== "integrated" ||

        attempt.environment !== "test" ||

        attempt.merchantAccount !==
            process.env.MP_TEST_MERCHANT_ACCOUNT
    ) {
        return "invalid_attempt";
    }

    // NÃO GERAR COBRANÇAS NOVAS.

    if (!attempt.dispatchStartedAt) {
        return "not_dispatched";
    }

    // PRESERVAR PENDÊNCIAS FINANCEIRAS.

    if (
        attempt.status === "needs_review" ||
        payment.status === "needs_review"
    ) {
        return "financial_review";
    }

    // CONSULTAR COBRANÇA EXISTENTE.

    const result =
        await recoverIntegratedPayment({
            orderId: order._id,
            storeId: order.store,
            paymentId: payment._id,
            attemptId: attempt._id
        });

    if (
        result.recoveryStatus !== "recovered"
    ) {
        return result.recoveryStatus;
    }

    if (
        result.order.paymentStatus === "needs_review"
    ) {
        return "financial_review";
    }

    if (
        result.order.paymentStatus === "paid"
    ) {
        return finalizeRecoveredOrder(
            result.order
        );
    }

    // Não liberar reservas sem confirmar
    // a situação financeira da cobrança.

    return "payment_synchronized";
}

// =====================================
// RECONCILIAR PEDIDOS PENDENTES
// =====================================

async function reconcilePendingOrders() {
    const storeId =
        validateConfiguration();

    const cursor = Order.find({
        store: storeId,

        channel: "online",

        paymentSchemaVersion: 2,

        paymentEnvironment: "test",

        status: "pending",

        paymentStatus: {
            $in: [
                "unpaid",
                "partially_paid",
                "paid"
            ]
        },

        "stockReservation.status": "reserved"
    })
        .select(
            "_id store status paymentStatus " +
            "stockReservation.status delivery.status"
        )
        .sort({ createdAt: 1 })
        .lean()
        .cursor();

    try {
        for await (const order of cursor) {
            if (stopping) break;

            try {
                const outcome =
                    await reconcileOrder(order);

                if (outcome === "finalized") {
                    console.log(
                        "Pedido recuperado e confirmado",
                        String(order._id)
                    );
                }

            } catch (error) {
                console.error(
                    "Falha ao reconciliar pedido",
                    {
                        orderId: String(order._id),

                        errorName: error.name
                    }
                );
            }

            if (!stopping) {
                await sleep(REQUEST_INTERVAL);
            }
        }

    } finally {
        await cursor.close();
    }
}

// =====================================
// RECUPERAR PEDIDOS BLOQUEADOS
// PELA ANTIGA REGRA DE FRETE
// =====================================

async function reconcileLegacyFeeReviews() {
    const storeId =
        validateConfiguration();

    const cursor = Order.find({
        store: storeId,

        channel: "online",

        paymentSchemaVersion: 2,

        paymentEnvironment: "test",

        paymentStatus: "paid",

        status: "preparing",

        fulfillmentMethod: "delivery",

        "stockReservation.status": "consumed",

        "delivery.provider": "uber_direct",

        "delivery.status": "quote_review",

        "delivery.reviewReason": "delivery_fee_changed",

        "delivery.deliveryId": null
    })
        .select("_id store")
        .sort({ createdAt: 1 })
        .lean()
        .cursor();

    try {
        for await (const order of cursor) {
            if (stopping) break;

            try {
                const result =
                    await ensureValidDeliveryQuote({
                        orderId: order._id,
                        storeId: order.store
                    });

                if (
                    result.status === "renewed" ||
                    result.status === "valid"
                ) {
                    console.log(
                        "Pendência antiga de frete resolvida",
                        String(order._id)
                    );
                }

            } catch (error) {
                console.error(
                    "Falha ao recuperar cotação",
                    {
                        orderId: String(order._id),

                        errorName: error.name
                    }
                );
            }

            if (!stopping) {
                await sleep(REQUEST_INTERVAL);
            }
        }

    } finally {
        await cursor.close();
    }
}

// =====================================
// EXECUTAR WORKER
// =====================================

async function main() {
    validateConfiguration();

    const watchMode =
        process.argv.includes("--watch");

    try {
        await mongoose.connect(
            process.env.MONGODB_URI
        );

        console.log(
            "Reconciliação de pagamentos iniciada."
        );

        do {
            try {
                await reconcilePendingOrders();

                if (!stopping) {
                    await reconcileLegacyFeeReviews();
                }

            } catch (error) {
                console.error(
                    "Falha na rodada de reconciliação",
                    {
                        errorName: error.name
                    }
                );

                if (!watchMode) {
                    throw error;
                }
            }

            if (!watchMode || stopping) {
                break;
            }

            await sleep(POLLING_INTERVAL);

        } while (!stopping);

    } finally {
        await mongoose.disconnect();

        console.log(
            "Reconciliação de pagamentos encerrada."
        );
    }
}

// =====================================
// INICIAR
// =====================================

main().catch(error => {
    console.error(
        "Erro na reconciliação de pagamentos",
        {
            errorName: error.name
        }
    );

    process.exitCode = 1;
});

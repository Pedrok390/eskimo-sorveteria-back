
const mongoose = require("mongoose");

const Order = require("../../models/orders");

const Payment = require("../../models/payments");

const PaymentAttempt = require(
    "../../models/paymentAttempts"
);

const Delivery = require("../../models/deliveries");

const gateway = require(
    "./providers/mercadoPago/gateway"
);

const {
    normalizePayment
} = require("./providers/mercadoPago");

const {
    toCents
} = require("../../utils/money");

// =====================================
// ERROS
// =====================================

function refundError(message, statusCode = 409) {

    return Object.assign(
        new Error(message),
        { statusCode }
    );
}

// =====================================
// VALIDAR AMBIENTE
// =====================================

function validateEnvironment(storeId) {

    if (
        process.env.NODE_ENV === "production" ||

        process.env.PAYMENTS_V2_ENABLED !== "true" ||

        !process.env.MP_TEST_MERCHANT_ACCOUNT ||

        !process.env.MP_TEST_ACCESS_TOKEN ||

        String(storeId) !==
            process.env.MP_TEST_STORE_ID
    ) {

        throw refundError(
            "Reembolso indisponível neste ambiente",
            503
        );
    }
}

// =====================================
// VALIDAR IDENTIFICADORES
// =====================================

function validateIdentifiers(orderId, storeId) {

    if (
        !mongoose.isValidObjectId(orderId) ||

        !mongoose.isValidObjectId(storeId)
    ) {

        throw refundError(
            "Identificadores inválidos",
            400
        );
    }
}

// =====================================
// BUSCAR PEDIDO
// =====================================

async function getRefundOrder({
    orderId,
    storeId
}) {

    const order = await Order.findOne({

        _id: orderId,

        store: storeId,

        channel: "online",

        paymentSchemaVersion: 2,

        paymentEnvironment: "test"

    }).lean();

    if (!order) {

        throw refundError(
            "Pedido não encontrado",
            404
        );
    }

    if (order.paymentStatus !== "paid") {

        throw refundError(
            "O pedido não possui pagamento integral aprovado"
        );
    }

    if (!order.paidAt) {

        throw refundError(
            "Data de aprovação indisponível"
        );
    }

    if (order.status !== "confirmed") {

        throw refundError(
            "O pedido já iniciou a preparação " +
            "ou não está disponível para cancelamento"
        );
    }

    if (
        order.stockReservation?.status !==
            "consumed"
    ) {

        throw refundError(
            "O estoque do pedido precisa ser verificado"
        );
    }

    if (
        !["delivery", "pickup"].includes(
            order.fulfillmentMethod
        )
    ) {

        throw refundError(
            "Forma de recebimento incompatível"
        );
    }

    return order;
}

// =====================================
// VERIFICAR ENTREGA
// =====================================

async function validateDelivery(order) {

    const delivery = await Delivery.exists({

        order: order._id

    });

    if (delivery || order.delivery?.deliveryId) {

        throw refundError(

            "O pedido possui uma entrega registrada. " +
            "O cancelamento precisa de análise administrativa."

        );
    }

    const blockedStatuses = [

        "dispatching",
        "pending",
        "pickup",
        "pickup_complete",
        "dropoff",
        "delivered",
        "canceled",
        "cancelled",
        "returned",
        "delivery_review",
        "needs_review"

    ];

    if (
        blockedStatuses.includes(
            order.delivery?.status
        )
    ) {

        throw refundError(
            "Situação da entrega incompatível com o reembolso"
        );
    }

    if (
        order.fulfillmentMethod === "delivery" &&

        (
            order.delivery?.provider !==
                "uber_direct" ||

            order.delivery?.status !== "quoted" ||

            order.delivery?.reviewReason
        )
    ) {

        throw refundError(
            "A cotação ou situação da entrega precisa ser verificada"
        );
    }
}

// =====================================
// VALIDAR PAGAMENTO
// =====================================

async function getRefundPayment(order) {

    const payments = await Payment.find({

        order: order._id

    }).lean();

    // Nesta primeira versão, permitir somente
    // pedidos pagos por uma única cobrança Pix.

    if (payments.length !== 1) {

        throw refundError(
            "O pedido possui uma composição de " +
            "pagamentos que exige análise"
        );
    }

    const payment = payments[0];

    const orderTotalInCents =
        toCents(order.total);

    if (

        String(payment.store) !==
            String(order.store) ||

        payment.method !== "pix" ||

        payment.currency !== "BRL" ||

        payment.status !== "approved" ||

        !payment.approvedAt ||

        !payment.approvedAttempt ||

        payment.refundedAmountInCents !== 0 ||

        orderTotalInCents <= 0 ||

        payment.amountInCents !==
            orderTotalInCents

    ) {

        throw refundError(
            "Pagamento incompatível com o reembolso integral"
        );
    }

    return payment;
}

// =====================================
// VALIDAR TENTATIVA DE PAGAMENTO
// =====================================

async function getRefundAttempt(payment) {

    const attempts = await PaymentAttempt.find({

        payment: payment._id

    }).lean();

    if (attempts.length !== 1) {

        throw refundError(
            "O histórico possui múltiplas tentativas " +
            "ou está incompleto"
        );
    }

    const attempt = attempts[0];

    if (

        String(attempt._id) !==
            String(payment.approvedAttempt) ||

        attempt.provider !== "mercado_pago" ||

        attempt.processingMode !== "integrated" ||

        attempt.environment !== "test" ||

        attempt.merchantAccount !==
            process.env.MP_TEST_MERCHANT_ACCOUNT ||

        attempt.status !== "approved" ||

        attempt.providerStatus !== "approved" ||

        attempt.active !== false ||

        !attempt.approvedAt ||

        !attempt.lastSyncedAt ||

        !attempt.providerUpdatedAt ||

        !attempt.externalReference ||

        !attempt.providerPaymentId ||

        !/^\d+$/.test(
            String(attempt.providerPaymentId)
        ) ||

        attempt.refundedAmountInCents !== 0 ||

        attempt.currency !== payment.currency ||

        attempt.amountInCents !==
            payment.amountInCents

    ) {

        throw refundError(
            "Tentativa de pagamento incompatível com o reembolso"
        );
    }

    return attempt;
}

// =====================================
// CONSULTAR MERCADO PAGO
// =====================================

async function validateProviderPayment(
    attempt
) {

    // Apenas consulta.
    // Nenhum valor será estornado nesta etapa.

    const providerPayment =
        await gateway.getPixPayment(
            attempt.providerPaymentId
        );

    const normalized =
        normalizePayment(
            attempt,
            providerPayment
        );

    if (

        normalized.status !== "approved" ||

        normalized.providerStatus !== "approved" ||

        normalized.refundedAmountInCents !== 0 ||

        normalized.amountInCents !==
            attempt.amountInCents ||

        normalized.providerPaymentId !==
            String(attempt.providerPaymentId) ||

        !normalized.approvedAt ||

        normalized.providerUpdatedAt <
            new Date(attempt.providerUpdatedAt)

    ) {

        throw refundError(
            "A situação financeira no Mercado Pago " +
            "não permite o reembolso automático"
        );
    }

    return normalized;
}

// =====================================
// VALIDAR REEMBOLSO INTEGRAL
// =====================================

async function validateFullRefund({
    orderId,
    storeId
}) {

    validateIdentifiers(
        orderId,
        storeId
    );

    validateEnvironment(storeId);

    const order = await getRefundOrder({

        orderId,
        storeId

    });

    await validateDelivery(order);

    const payment =
        await getRefundPayment(order);

    const attempt =
        await getRefundAttempt(payment);

    const providerResult =
        await validateProviderPayment(attempt);

    // Verificar se o pedido mudou enquanto
    // consultávamos a operadora.

    const currentOrder =
        await getRefundOrder({

            orderId,
            storeId

        });

    if (

        currentOrder.paymentRevision !==
            order.paymentRevision ||

        toCents(currentOrder.total) !==
            payment.amountInCents

    ) {

        throw refundError(
            "Pedido alterado durante a validação"
        );
    }

    await validateDelivery(currentOrder);

    const currentPayment =
        await getRefundPayment(currentOrder);

    const currentAttempt =
        await getRefundAttempt(currentPayment);

    if (

        String(currentPayment._id) !==
            String(payment._id) ||

        String(currentAttempt._id) !==
            String(attempt._id) ||

        String(currentAttempt.providerPaymentId) !==
            String(attempt.providerPaymentId)

    ) {

        throw refundError(
            "Pagamento alterado durante a validação"
        );
    }

    return {

        eligible: true,

        environment: "test",

        orderId: String(order._id),

        storeId: String(order.store),

        paymentId: String(payment._id),

        attemptId: String(attempt._id),

        provider: "mercado_pago",

        providerPaymentId:
            String(attempt.providerPaymentId),

        paymentRevision:
            order.paymentRevision,

        amountInCents:
            payment.amountInCents,

        currency: payment.currency,

        providerStatus:
            providerResult.providerStatus,

        checkedAt: new Date()

    };
}

// =====================================
// EXPORTAR SERVIÇOS
// =====================================

module.exports = {

    validateFullRefund

};

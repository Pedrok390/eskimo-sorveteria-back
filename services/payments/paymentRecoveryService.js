
const mongoose = require("mongoose");

const Order = require("../../models/orders");

const Payment = require("../../models/payments");

const PaymentAttempt = require(
    "../../models/paymentAttempts"
);

const gateway = require(
    "./providers/mercadoPago/gateway"
);

const {
    normalizePayment
} = require("./providers/mercadoPago");

const {
    applyProviderResult
} = require("./paymentSyncService");

function recoveryError(message, statusCode = 409) {

    return Object.assign(
        new Error(message),
        { statusCode }
    );
}

// =====================================
// BUSCAR CONTEXTO DA TENTATIVA
// =====================================

async function getAttemptContext({

    orderId,
    storeId,
    paymentId,
    attemptId

}) {

    if (
        process.env.PAYMENTS_V2_ENABLED !== "true" ||
        String(storeId) !== process.env.MP_TEST_STORE_ID ||
        !process.env.MP_TEST_MERCHANT_ACCOUNT
    ) {
        throw recoveryError(
            "Recuperação indisponível",
            503
        );
    }

    if (
        ![
            orderId,
            storeId,
            paymentId,
            attemptId
        ].every(id => mongoose.isValidObjectId(id))
    ) {
        throw recoveryError(
            "Identificadores inválidos",
            400
        );
    }

    const order = await Order.findOne({

        _id: orderId,

        store: storeId,

        channel: "online",

        paymentSchemaVersion: 2,

        paymentEnvironment: "test"
    });

    if (!order) {
        throw recoveryError(
            "Pedido não encontrado",
            404
        );
    }

    const payment = await Payment.findOne({

        _id: paymentId,

        order: order._id,

        store: order.store,

        method: "pix"
    });

    if (!payment) {
        throw recoveryError(
            "Pagamento não encontrado",
            404
        );
    }

    const attempt = await PaymentAttempt.findOne({

        _id: attemptId,

        payment: payment._id,

        provider: "mercado_pago",

        processingMode: "integrated",

        environment: "test",

        merchantAccount:
            process.env.MP_TEST_MERCHANT_ACCOUNT
    });

    if (!attempt) {
        throw recoveryError(
            "Tentativa não encontrada",
            404
        );
    }

    return {
        order,
        payment,
        attempt
    };
}

// =====================================
// RECUPERAR PAGAMENTO
// =====================================

async function recoverIntegratedPayment(params) {

    const context = await getAttemptContext(
        params
    );

    const { attempt } = context;

    if (!attempt.dispatchStartedAt) {

        return {
            recoveryStatus: "not_dispatched",
            ...context
        };
    }

    let externalPaymentId =
        attempt.providerPaymentId;

    // SE O ID NÃO FOI ARMAZENADO,
    // PESQUISAR PELA REFERÊNCIA EXTERNA.

    if (!externalPaymentId) {

        externalPaymentId =
            await gateway.findPaymentIdByReference(
                attempt.externalReference
            );
    }

    if (!externalPaymentId) {

        return {
            recoveryStatus: "not_found",
            ...context
        };
    }

    // CONSULTAR OS DADOS COMPLETOS.

    const externalPayment =
        await gateway.getPixPayment(
            externalPaymentId
        );

    // VALIDAR A RESPOSTA.

    const providerResult =
        normalizePayment(
            attempt,
            externalPayment
        );

    // SINCRONIZAR O BANCO DE DADOS.

    const result = await applyProviderResult({

        ...params,

        providerResult

    });

    return {

        recoveryStatus: "recovered",

        ...result
    };
}

// =====================================
// SOLICITAR CANCELAMENTO EXTERNO
// =====================================

async function cancelIntegratedPayment(params) {

    const result =
        await recoverIntegratedPayment(params);

    if (result.recoveryStatus !== "recovered") {

        throw recoveryError(
            "Não foi possível localizar a cobrança"
        );
    }

    const {
        attempt,
        order,
        payment
    } = result;

    // CANCELAMENTO JÁ CONFIRMADO.

    if (
        ["cancelled", "rejected"].includes(attempt.status) &&
        !attempt.active &&
        !attempt.approvedAt &&
        !payment.approvedAt
    ) {

        return result;
    }

    // IMPEDIR CANCELAMENTO INDEVIDO.

    if (
        order.status !== "pending" ||
        order.paymentStatus !== "unpaid" ||
        payment.approvedAttempt ||
        payment.approvedAt ||
        !attempt.active ||
        !["pending", "processing"].includes(attempt.status)
    ) {
        throw recoveryError(
            "Pagamento indisponível para cancelamento"
        );
    }

    // SOLICITAR CANCELAMENTO AO PROVEDOR.

    try {

        await gateway.cancelPixPayment(
            attempt.providerPaymentId
        );

    } catch (error) {

        // A COBRANÇA PODE TER SIDO PAGA
        // DURANTE A SOLICITAÇÃO.

        console.error(
            "Cancelamento externo não confirmado",
            {
                attemptId: String(attempt._id),

                providerStatus:
                    error.providerStatus || null
            }
        );
    }

    // SEMPRE CONSULTAR O ESTADO MAIS RECENTE.

    const updated =
        await recoverIntegratedPayment(params);

    if (
        updated.recoveryStatus !== "recovered" ||
        !["cancelled", "rejected"].includes(
            updated.attempt.status
        ) ||
        updated.attempt.active ||
        updated.attempt.approvedAt ||
        updated.payment.approvedAttempt
    ) {
        throw recoveryError(
            "Cancelamento ainda não confirmado"
        );
    }

    return updated;
}

module.exports = {

    recoverIntegratedPayment,

    cancelIntegratedPayment

};

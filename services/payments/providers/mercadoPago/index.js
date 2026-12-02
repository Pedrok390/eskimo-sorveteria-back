
const {
    ATTEMPT_STATUS
} = require("../../paymentStatus");

const {
    toCents
} = require("../../../../utils/money");

// =====================================
// NORMALIZAR STATUS
// =====================================

function normalizeStatus(payment) {

    if (payment.refundedAmount > 0) {
        return ATTEMPT_STATUS.NEEDS_REVIEW;
    }

    switch (payment.status) {

        case "pending":
            return ATTEMPT_STATUS.PENDING;

        case "in_process":
            return ATTEMPT_STATUS.PROCESSING;

        case "approved":
            return ATTEMPT_STATUS.APPROVED;

        case "rejected":
            return ATTEMPT_STATUS.REJECTED;

        case "cancelled":
            return ATTEMPT_STATUS.CANCELLED;

        default:
            return ATTEMPT_STATUS.NEEDS_REVIEW;
    }
}

// =====================================
// VALIDAR TENTATIVA
// =====================================

function validateAttempt(attempt) {

    if (
        attempt.provider !== "mercado_pago" ||
        attempt.processingMode !== "integrated" ||
        attempt.environment !== "test" ||
        attempt.currency !== "BRL" ||
        !attempt.merchantAccount ||
        !attempt.externalReference ||
        !attempt.idempotencyKey ||
        !Number.isSafeInteger(attempt.amountInCents) ||
        attempt.amountInCents <= 0
    ) {
        throw new Error(
            "Tentativa Mercado Pago inválida"
        );
    }
}

// =====================================
// NORMALIZAR RESPOSTA DO PROVEDOR
// =====================================

function normalizePayment(attempt, payment) {

    validateAttempt(attempt);

    const amountInCents = toCents(payment.amount);

    const refundedAmountInCents = toCents(
        payment.refundedAmount ?? 0
    );

    if (
        payment.provider !== "mercado_pago" ||

        !/^\d+$/.test(String(payment.paymentId)) ||

        payment.externalReference !==
            attempt.externalReference ||

        payment.currency !== attempt.currency ||

        payment.paymentMethod !== "pix" ||

        payment.liveMode !== false ||

        amountInCents !== attempt.amountInCents ||

        refundedAmountInCents > amountInCents
    ) {
        throw new Error(
            "Resposta incompatível com a tentativa"
        );
    }

    if (
        attempt.providerPaymentId &&
        String(attempt.providerPaymentId) !==
            String(payment.paymentId)
    ) {
        throw new Error(
            "Identificador externo divergente"
        );
    }

    const providerUpdatedAt = new Date(
        payment.updatedAt
    );

    if (
        !payment.updatedAt ||
        !Number.isFinite(providerUpdatedAt.getTime())
    ) {
        throw new Error(
            "Data de atualização inválida"
        );
    }

    const status = normalizeStatus(payment);

    const approvedAt = payment.approvedAt
        ? new Date(payment.approvedAt)
        : null;

    if (
        (approvedAt &&
            !Number.isFinite(approvedAt.getTime())) ||
        (status === ATTEMPT_STATUS.APPROVED &&
            !approvedAt)
    ) {
        throw new Error(
            "Data de aprovação inválida"
        );
    }

    const expiresAt = payment.expiresAt
        ? new Date(payment.expiresAt)
        : null;

    if (
        expiresAt &&
        !Number.isFinite(expiresAt.getTime())
    ) {
        throw new Error(
            "Data de expiração inválida"
        );
    }
    return {

        providerPaymentId:
            String(payment.paymentId),

        externalReference:
            payment.externalReference,

        amountInCents,

        currency: payment.currency,

        status,

        providerStatus:
            payment.status,

        statusDetail:
            payment.statusDetail || null,

        refundedAmountInCents,

        approvedAt,

        providerUpdatedAt,

        expiresAt,
            pix: {
                qrCode: payment.qrCode || null,

                qrCodeBase64:
                    payment.qrCodeBase64 || null,

                ticketUrl:
                    payment.ticketUrl || null
            },

        lastSyncedAt: new Date()
    };
}

// =====================================
// CRIAR ADAPTADOR
// =====================================

function createMercadoPagoAdapter(gateway) {

    if (
        typeof gateway?.createPixPayment !== "function" ||
        typeof gateway?.getPixPayment !== "function"
    ) {
        throw new Error(
            "Gateway Mercado Pago inválido"
        );
    }

    return Object.freeze({

        provider: "mercado_pago",

        processingMode: "integrated",

        // CRIAR COBRANÇA PIX

        async createPayment({ attempt, payer }) {

            validateAttempt(attempt);

            if (
                attempt.status !== ATTEMPT_STATUS.CREATING ||
                !attempt.active ||
                attempt.providerPaymentId
            ) {
                throw new Error(
                    "Tentativa indisponível para processamento"
                );
            }

            const expiresAt = new Date(
                attempt.expiresAt
            );

            if (
                !attempt.expiresAt ||
                !Number.isFinite(expiresAt.getTime()) ||
                expiresAt.getTime() <= Date.now()
            ) {
                throw new Error(
                    "Expiração da tentativa inválida"
                );
            }

            const payment = await gateway.createPixPayment({

                amountInCents:
                    attempt.amountInCents,

                email: payer.email,

                cpf: payer.cpf,

                externalReference:
                    attempt.externalReference,

                idempotencyKey:
                    attempt.idempotencyKey,

                expiresAt:
                    expiresAt.toISOString()

            });

            return normalizePayment(
                attempt,
                payment
            );
        },

        // CONSULTAR COBRANÇA

        async getPayment({ attempt }) {

            validateAttempt(attempt);

            if (!attempt.providerPaymentId) {
                throw new Error(
                    "Pagamento externo não encontrado"
                );
            }

            const payment =
                await gateway.getPixPayment(
                    attempt.providerPaymentId
                );

            return normalizePayment(
                attempt,
                payment
            );
        }

    });
}

module.exports = {

    createMercadoPagoAdapter,

    normalizePayment,

    normalizeStatus

};

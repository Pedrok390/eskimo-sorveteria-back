
const {
    ATTEMPT_STATUS,
    PAYMENT_STATUS
} = require("../../paymentStatus");

const SUPPORTED_METHODS = Object.freeze([

    "cash",
    "pix",
    "credit",
    "debit",
    "voucher"

]);

function prepareManualApproval({

    attempt,

    payment,

    employeeId,

    receivedAmountInCents

}) {

    // =================================
    // VALIDAR TENTATIVA
    // =================================

    if (
        attempt.provider !== "manual" ||
        attempt.processingMode !== "manual" ||
        attempt.environment !== "test" ||
        attempt.status !== ATTEMPT_STATUS.CREATING ||
        !attempt.active
    ) {
        throw new Error(
            "Tentativa manual inválida"
        );
    }

    if (
        !employeeId ||
        !/^[a-f0-9]{24}$/i.test(String(employeeId))
    ) {
        throw new Error(
            "Funcionário responsável obrigatório"
        );
    }

    if (
        String(attempt.payment) !==
            String(payment._id) ||

        payment.status !== PAYMENT_STATUS.PROCESSING ||

        payment.approvedAttempt ||

        payment.amountInCents !==
            attempt.amountInCents ||

        payment.currency !== attempt.currency ||

        !Number.isSafeInteger(payment.amountInCents) ||

        payment.amountInCents <= 0 ||

        !SUPPORTED_METHODS.includes(payment.method)
    ) {
        throw new Error(
            "Pagamento incompatível com a tentativa"
        );
    }

    // =================================
    // CALCULAR TROCO
    // =================================

    let receivedAmount = payment.amountInCents;

    let changeInCents = 0;

    if (payment.method === "cash") {

        if (
            !Number.isSafeInteger(receivedAmountInCents) ||
            receivedAmountInCents < payment.amountInCents
        ) {
            throw new Error(
                "Valor recebido insuficiente ou inválido"
            );
        }

        receivedAmount = receivedAmountInCents;

        changeInCents =
            receivedAmount - payment.amountInCents;
    }

    // =================================
    // PREPARAR RESULTADO
    // =================================

    const approvedAt = new Date();

    return {

        providerPaymentId: null,

        amountInCents:
            payment.amountInCents,

        currency:
            payment.currency,

        status:
            ATTEMPT_STATUS.APPROVED,

        providerStatus:
            "manual_approved",

        refundedAmountInCents: 0,

        approvedAt,

        providerUpdatedAt:
            approvedAt,

        lastSyncedAt:
            approvedAt,

        employee:
            employeeId,

        receivedAmountInCents:
            receivedAmount,

        changeInCents
    };
}

module.exports = {

    provider: "manual",

    processingMode: "manual",

    prepareManualApproval

};


const PixCheckout = require(
    "../../models/pixCheckouts"
);

const {
    getPixPayment
} = require("./mercadoPagoPix");

// =====================================
// CONVERTER STATUS DO MERCADO PAGO
// =====================================

function resolveCheckoutStatus(payment) {

    if (Number(payment.refundedAmount) > 0) {
        return "needs_review";
    }

    switch (payment.status) {

        case "approved":
            return "payment_approved";

        case "pending":
        case "in_process":
            return "awaiting_payment";

        case "rejected":
            return "payment_rejected";

        case "cancelled":
            return "payment_cancelled";

        case "refunded":
        case "charged_back":
        case "in_mediation":
            return "needs_review";

        default:
            return "needs_review";
    }
}

// =====================================
// VALIDAR PAGAMENTO
// =====================================

function validatePayment(checkout, payment) {

    const expectedReference =
        `eskimo:${checkout._id}`;

    const amountInCents = Math.round(
        Number(payment.amount) * 100
    );

    if (
        String(payment.paymentId) !==
            String(checkout.payment.paymentId) ||

        payment.externalReference !==
            expectedReference ||

        payment.currency !== "BRL" ||

        payment.paymentMethod !== "pix" ||

        !Number.isSafeInteger(amountInCents) ||

        amountInCents !== checkout.amountInCents
    ) {
        const error = new Error(
            "Os dados do pagamento não correspondem ao checkout"
        );

        error.statusCode = 502;

        throw error;
    }
}

// =====================================
// SINCRONIZAR PAGAMENTO
// =====================================

async function syncPixPayment(
    checkout,
    providerPayment = null
) {

    if (!checkout?.payment?.paymentId) {
        return checkout;
    }

    const payment =
        providerPayment ||
        await getPixPayment(
            checkout.payment.paymentId
        );

    // Validar identidade e valor da cobrança.

    validatePayment(checkout, payment);

    const providerUpdatedAt = new Date(
        payment.updatedAt
    );

    if (
        !payment.updatedAt ||
        !Number.isFinite(
            providerUpdatedAt.getTime()
        )
    ) {
        throw new Error(
            "Data de atualização do pagamento inválida"
        );
    }

    const checkoutStatus =
        resolveCheckoutStatus(payment);

    // =================================
    // ATUALIZAR DE FORMA ATÔMICA
    // =================================

    const updatedCheckout =
        await PixCheckout.findOneAndUpdate(
            {
                _id: checkout._id,

                "payment.paymentId":
                    payment.paymentId,

                $or: [
                    {
                        "payment.providerUpdatedAt":
                            null
                    },
                    {
                        "payment.providerUpdatedAt": {
                            $lt: providerUpdatedAt
                        }
                    }
                ]
            },

            {
                $set: {
                    status: checkoutStatus,

                    "payment.status":
                        payment.status,

                    "payment.statusDetail":
                        payment.statusDetail || null,

                    "payment.approvedAt":
                        payment.approvedAt
                            ? new Date(payment.approvedAt)
                            : null,

                    "payment.providerUpdatedAt":
                        providerUpdatedAt,

                    "payment.lastSyncedAt":
                        new Date()
                }
            },

            {
                new: true,
                runValidators: true
            }
        );

    // Se outra requisição já atualizou
    // esta cobrança, recuperar o estado atual.

    if (!updatedCheckout) {
        return PixCheckout.findById(
            checkout._id
        );
    }

    return updatedCheckout;
}

module.exports = {
    syncPixPayment
};

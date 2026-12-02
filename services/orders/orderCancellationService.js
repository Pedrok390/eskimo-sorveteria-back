
const mongoose = require("mongoose");

const Order = require("../../models/orders");

const Checkout = require("../../models/checkouts");

const Payment = require("../../models/payments");

const PaymentAttempt = require(
    "../../models/paymentAttempts"
);

const {
    releaseOrderReservation
} = require("../stock/stockReservationService");

function cancellationError(message, statusCode = 409) {

    return Object.assign(
        new Error(message),
        { statusCode }
    );
}

// =====================================
// VERIFICAR TENTATIVA SEGURA
// =====================================

function isSafeToCancel(attempt) {

    if (
        attempt.approvedAt ||
        attempt.refundedAmountInCents !== 0 ||
        attempt.provider !== "mercado_pago" ||
        attempt.processingMode !== "integrated" ||
        attempt.environment !== "test"
    ) {

        return false;
    }

    // COBRANÇA NUNCA ENVIADA.

    if (!attempt.dispatchStartedAt) {

        return (

            !attempt.providerPaymentId &&

            (
                attempt.status === "creating" ||
                (
                    attempt.status === "cancelled" &&
                    !attempt.active
                )
            )
        );
    }

    // COBRANÇA EXTERNA COM STATUS TERMINAL.

    return (

        Boolean(attempt.providerPaymentId) &&

        Boolean(attempt.lastSyncedAt) &&

        Boolean(attempt.providerUpdatedAt) &&

        !attempt.active &&

        ["cancelled", "rejected"].includes(
            attempt.status
        ) &&

        attempt.providerStatus === attempt.status
    );
}

// =====================================
// CANCELAR PEDIDO NÃO PAGO
// =====================================

async function cancelUnpaidOnlineOrder({

    orderId,

    storeId

}) {

    if (
        process.env.PAYMENTS_V2_ENABLED !== "true" ||
        String(storeId) !== process.env.MP_TEST_STORE_ID
    ) {
        throw cancellationError(
            "Cancelamento V2 indisponível",
            503
        );
    }

    if (
        !mongoose.isValidObjectId(orderId) ||
        !mongoose.isValidObjectId(storeId)
    ) {
        throw cancellationError(
            "Identificadores inválidos",
            400
        );
    }

    const session =
        await mongoose.startSession();

    let result;

    try {

        await session.withTransaction(async () => {

            // BLOQUEAR ALTERAÇÕES FINANCEIRAS.

            const order =
                await Order.findOneAndUpdate(

                    {
                        _id: orderId,

                        store: storeId,

                        channel: "online",

                        paymentSchemaVersion: 2,

                        paymentEnvironment: "test"
                    },

                    {
                        $inc: {
                            paymentRevision: 1
                        }
                    },

                    {
                        new: true,

                        session
                    }
                );

            if (!order) {

                throw cancellationError(
                    "Pedido não encontrado",
                    404
                );
            }

            // VERIFICAR SITUAÇÃO FINANCEIRA.

            if (
                order.paymentStatus !== "unpaid" ||
                order.paidAt
            ) {
                throw cancellationError(
                    "Pedido possui histórico de pagamento"
                );
            }

            // IDEMPOTÊNCIA.

            if (
                order.status === "cancelled" &&

                order.stockReservation.status ===
                    "released"
            ) {

                result = order;

                return;
            }

            if (
                order.status !== "pending" ||

                order.stockReservation.status !==
                    "reserved"
            ) {
                throw cancellationError(
                    "Pedido indisponível para cancelamento"
                );
            }

            // BUSCAR TODOS OS PAGAMENTOS.

            const payments = await Payment.find({

                order: order._id

            }).session(session);

            for (const payment of payments) {

                if (
                    String(payment.store) !==
                        String(order.store) ||

                    payment.method !== "pix" ||

                    payment.approvedAt ||

                    payment.approvedAttempt ||

                    payment.refundedAmountInCents !== 0 ||

                    ![
                        "pending",
                        "processing",
                        "rejected",
                        "cancelled"
                    ].includes(payment.status)
                ) {
                    throw cancellationError(
                        "Pagamento exige verificação"
                    );
                }

                const attempts =
                    await PaymentAttempt.find({

                        payment: payment._id

                    }).session(session);

                if (
                    payment.status === "processing" &&
                    attempts.length === 0
                ) {
                    throw cancellationError(
                        "Histórico de pagamento inconsistente"
                    );
                }

                // VERIFICAR TODAS AS TENTATIVAS.

                for (const attempt of attempts) {

                    if (!isSafeToCancel(attempt)) {

                        throw cancellationError(

                            "Existe uma cobrança pendente " +
                            "ou com resultado desconhecido"
                        );
                    }
                }

                // CANCELAR TENTATIVAS NÃO ENVIADAS.

                for (const attempt of attempts) {

                    if (
                        !attempt.dispatchStartedAt &&
                        attempt.status === "creating"
                    ) {

                        attempt.status = "cancelled";

                        attempt.active = false;

                        attempt.statusDetail =
                            "local_cancelled_before_dispatch";

                        await attempt.save({
                            session
                        });
                    }
                }

                payment.status = "cancelled";

                await payment.save({
                    session
                });
            }

            // VALIDAR CHECKOUT.

            const checkout =
                await Checkout.findOne({

                    _id: order.checkout,

                    client: order.client,

                    store: order.store,

                    status: "submitted"

                }).session(session);

            if (!checkout) {

                throw cancellationError(
                    "Checkout indisponível"
                );
            }

            // CANCELAR PEDIDO.

            order.status = "cancelled";

            // LIBERAR PRODUTOS RESERVADOS.

            await releaseOrderReservation({

                order,

                session

            });

            // CANCELAR CHECKOUT.

            checkout.status = "cancelled";

            await checkout.save({
                session
            });

            result = order;

        });

        return result;

    } finally {

        await session.endSession();
    }
}

module.exports = {

    cancelUnpaidOnlineOrder

};

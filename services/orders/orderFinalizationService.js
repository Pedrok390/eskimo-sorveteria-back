
const mongoose = require("mongoose");

const Order = require("../../models/orders");

const Checkout = require("../../models/checkouts");

const Payment = require("../../models/payments");

const PaymentAttempt = require(
    "../../models/paymentAttempts"
);

const {
    toCents
} = require("../../utils/money");

const {
    consumeOrderReservation
} = require("../stock/stockReservationService");

function finalizationError(message) {

    return Object.assign(
        new Error(message),
        { statusCode: 409 }
    );
}

async function finalizePaidOrder({

    orderId,

    storeId

}) {

    if (
        process.env.PAYMENTS_V2_ENABLED !== "true" ||
        String(storeId) !== process.env.MP_TEST_STORE_ID
    ) {
        throw finalizationError(
            "Finalização V2 indisponível"
        );
    }

    const session =
        await mongoose.startSession();

    let result;

    try {

        await session.withTransaction(async () => {

            // BLOQUEAR ALTERAÇÕES CONCORRENTES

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

                throw finalizationError(
                    "Pedido não encontrado"
                );
            }

            if (order.paymentStatus !== "paid") {

                throw finalizationError(
                    "Pagamento não confirmado"
                );
            }

            // IMPEDIR BAIXA DUPLICADA

            if (
                order.stockReservation.status ===
                    "consumed" &&

                [
                    "confirmed",
                    "preparing",
                    "out_for_delivery",
                    "completed"
                ].includes(order.status)
            ) {
                result = order;

                return;
            }

            if (
                order.status !== "pending" ||

                order.stockReservation.status !==
                    "reserved"
            ) {
                throw finalizationError(
                    "Pedido indisponível"
                );
            }

            // VERIFICAR PAGAMENTOS

            const payments = await Payment.find({

                order: order._id,

                store: order.store

            }).session(session);

            let approvedAmountInCents = 0;

            for (const payment of payments) {

                if (
                    payment.status !== "approved" ||
                    !payment.approvedAttempt ||
                    !payment.approvedAt ||
                    payment.refundedAmountInCents !== 0
                ) {
                    throw finalizationError(
                        "Pagamento inconsistente"
                    );
                }

                const attempt =
                    await PaymentAttempt.findOne({

                        _id: payment.approvedAttempt,

                        payment: payment._id,

                        status: "approved",

                        active: false,

                        environment: "test",

                        amountInCents:
                            payment.amountInCents,

                        currency: payment.currency,

                        refundedAmountInCents: 0

                    }).session(session);

                if (!attempt) {

                    throw finalizationError(
                        "Aprovação financeira inválida"
                    );
                }

                approvedAmountInCents +=
                    payment.amountInCents;
            }

            if (
                !payments.length ||

                !Number.isSafeInteger(
                    approvedAmountInCents
                ) ||

                approvedAmountInCents !==
                    toCents(order.total)
            ) {
                throw finalizationError(
                    "Valor pago diferente do pedido"
                );
            }

            // VALIDAR CHECKOUT

            const checkout =
                await Checkout.findOne({

                    _id: order.checkout,

                    client: order.client,

                    store: order.store,

                    status: "submitted"

                }).session(session);

            if (!checkout) {

                throw finalizationError(
                    "Checkout indisponível"
                );
            }

            // VALIDAR COTAÇÃO DE ENTREGA
            if (
                order.fulfillmentMethod === "delivery" &&

                order.delivery.status !== "quoted"
            ) {

                throw finalizationError(
                    "Cotação de entrega exige verificação"
                );
            }
            if (
                order.fulfillmentMethod === "delivery" &&

                (
                    !order.delivery.quoteExpiresAt ||

                    order.delivery.quoteExpiresAt <=
                        new Date()
                )
            ) {
                throw finalizationError(
                    "Cotação expirada. " +
                    "Pedido pago aguardando nova cotação."
                );
            }

            // REALIZAR BAIXA DEFINITIVA

            await consumeOrderReservation({

                order,

                session

            });

            // CONFIRMAR PEDIDO

            order.status = "confirmed";

            await order.save({ session });

            // FINALIZAR CHECKOUT

            checkout.status = "completed";

            await checkout.save({ session });

            result = order;

        });

        return result;

    } finally {

        await session.endSession();
    }
}

module.exports = {

    finalizePaidOrder

};

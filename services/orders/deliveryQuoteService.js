
const Order = require("../../models/orders");

const {
    createUberQuote
} = require("../uber/uberQuotes");

const {
    toCents
} = require("../../utils/money");

function quoteError(message) {

    return Object.assign(

        new Error(message),

        { statusCode: 409 }

    );
}

// =====================================
// GARANTIR COTAÇÃO VÁLIDA
// =====================================

async function ensureValidDeliveryQuote({

    orderId,

    storeId

}) {

    if (
        process.env.PAYMENTS_V2_ENABLED !== "true" ||

        String(storeId) !==
            process.env.MP_TEST_STORE_ID
    ) {
        throw quoteError(
            "Renovação de cotação indisponível"
        );
    }

    const order = await Order.findOne({

        _id: orderId,

        store: storeId,

        channel: "online",

        paymentSchemaVersion: 2,

        paymentEnvironment: "test",

        paymentStatus: "paid",

        status: "pending",

        "stockReservation.status": "reserved"
    });

    if (!order) {

        throw quoteError(
            "Pedido indisponível para cotação"
        );
    }

    if (
        order.fulfillmentMethod !== "delivery"
    ) {

        return {

            status: "not_required",

            order

        };
    }

    if (
        order.delivery.status === "quote_review"
    ) {

        return {

            status: "needs_review",

            order

        };
    }

    // VERIFICAR COTAÇÃO EXISTENTE.
    // MARGEM INTERNA DE 60 SEGUNDOS.

    if (

        order.delivery.quoteId &&

        order.delivery.quoteExpiresAt &&

        order.delivery.quoteExpiresAt.getTime() >
            Date.now() + 60000

    ) {

        return {

            status: "valid",

            order

        };
    }

    // SOLICITAR NOVA COTAÇÃO.

    const quote = await createUberQuote({

        storeId,

        dropoffAddress:
            order.customer.address.toObject()

    });

    const expiresAt =
        new Date(quote.expiresAt);

    if (
        !quote.quoteId ||

        quote.currency !== "BRL" ||

        !Number.isSafeInteger(quote.feeInCents) ||

        quote.feeInCents < 0 ||

        !Number.isFinite(expiresAt.getTime()) ||

        expiresAt.getTime() <= Date.now() + 60000
    ) {

        throw quoteError(
            "Nova cotação inválida"
        );
    }

    const originalFeeInCents =
        toCents(order.deliveryFee);

    const samePrice =

        quote.feeInCents ===
        originalFeeInCents;

    // PRESERVAR O VALOR PAGO PELO CLIENTE.

    const updates = {

        "delivery.latestQuote": {

            quoteId: quote.quoteId,

            feeInCents: quote.feeInCents,

            expiresAt,

            quotedAt: new Date()

        },

        "delivery.status":
            samePrice
                ? "quoted"
                : "quote_review",

        "delivery.reviewReason":
            samePrice
                ? null
                : "delivery_fee_changed"

    };

    if (samePrice) {

        updates["delivery.quoteId"] =
            quote.quoteId;

        updates["delivery.quoteExpiresAt"] =
            expiresAt;
    }

    // IMPEDIR ALTERAÇÃO CONCORRENTE.
    // A CONSULTA UBER OCORRE FORA DA TRANSAÇÃO.

    const updatedOrder =
        await Order.findOneAndUpdate(

            {
                _id: order._id,

                store: order.store,

                paymentSchemaVersion: 2,

                paymentEnvironment: "test",

                paymentRevision:
                    order.paymentRevision,

                paymentStatus: "paid",

                status: "pending",

                "stockReservation.status":
                    "reserved"
            },

            {
                $set: updates,

                $inc: {
                    paymentRevision: 1
                }
            },

            {
                new: true,

                runValidators: true
            }
        );

    if (!updatedOrder) {

        throw quoteError(
            "Pedido alterado durante a cotação"
        );
    }

    return {

        status:
            samePrice
                ? "renewed"
                : "needs_review",

        order: updatedOrder

    };
}

module.exports = {

    ensureValidDeliveryQuote

};

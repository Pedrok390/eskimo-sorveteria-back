
const Order = require("../../models/orders");
const Delivery = require("../../models/deliveries");

const {
    createUberQuote
} = require("../uber/uberQuotes");

const {
    toCents
} = require("../../utils/money");

const {

    renewLalamovePaidQuote

} = require("../lalamove/lalamovePaidQuote");

function quoteError(message) {
    return Object.assign(
        new Error(message),
        { statusCode: 409 }
    );
}

// =====================================
// RENOVAR COTAÇÃO DE ENTREGA
// =====================================

async function ensureValidDeliveryQuote({
    orderId,
    storeId
}) {
    if (
        process.env.PAYMENTS_V2_ENABLED !== "true" ||
        String(storeId) !== process.env.MP_TEST_STORE_ID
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

        $or: [
            {
                status: "pending",
                "stockReservation.status": "reserved"
            },

            // Recuperar pedidos que ficaram bloqueados
            // pela antiga regra de diferença de frete.

            {
                status: "preparing",
                "stockReservation.status": "consumed",
                "delivery.status": "quote_review",
                "delivery.reviewReason": "delivery_fee_changed"
            }
        ]
    });

    if (!order) {
        throw quoteError(
            "Pedido indisponível para cotação"
        );
    }

    if (order.fulfillmentMethod !== "delivery") {
        return {
            status: "not_required",
            order
        };
    }

    if (order.delivery.provider === "lalamove") {

        return renewLalamovePaidQuote({

            order,

            Order,

            Delivery
        });
    }

    const legacyFeeReview =
        order.delivery.status === "quote_review" &&
        order.delivery.reviewReason === "delivery_fee_changed";

    // Não resolver automaticamente outras pendências.

    if (
        order.delivery.provider !== "uber_direct" ||

        order.delivery.deliveryId ||

        (
            order.delivery.status !== "quoted" &&
            !legacyFeeReview
        )
    ) {
        return {
            status: "needs_review",
            order
        };
    }

    const existingDelivery = await Delivery.exists({
        order: order._id
    });

    if (existingDelivery) {
        return {
            status: "needs_review",
            order
        };
    }

    // =====================================
    // VERIFICAR VALIDADE DA COTAÇÃO ATUAL
    // =====================================

    if (
        order.delivery.status === "quoted" &&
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

    // =====================================
    // SOLICITAR NOVA COTAÇÃO
    // =====================================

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

    // =====================================
    // DIFERENÇA DE FRETE
    // =====================================

    const originalFeeInCents =
        toCents(order.deliveryFee);

    const differenceInCents =
        quote.feeInCents - originalFeeInCents;

    // =====================================
    // ATUALIZAR COTAÇÃO
    // =====================================

    const updatedOrder =
        await Order.findOneAndUpdate(
            {
                _id: order._id,
                store: order.store,

                channel: "online",

                paymentSchemaVersion: 2,

                paymentEnvironment: "test",

                paymentRevision:
                    order.paymentRevision,

                paymentStatus: "paid",

                status: order.status,

                "stockReservation.status":
                    order.stockReservation.status,

                "delivery.provider": "uber_direct",

                "delivery.deliveryId": null,

                "delivery.status":
                    order.delivery.status,

                "delivery.reviewReason":
                    order.delivery.reviewReason || null
            },
            {
                $set: {
                    "delivery.quoteId":
                        quote.quoteId,

                    "delivery.quoteExpiresAt":
                        expiresAt,

                    "delivery.latestQuote": {
                        quoteId: quote.quoteId,
                        feeInCents: quote.feeInCents,
                        expiresAt,
                        quotedAt: new Date()
                    },

                    "delivery.status":
                        "quoted",

                    "delivery.reviewReason":
                        null
                },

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

    // O valor pago pelo cliente permanece intacto.

    return {
        status: "renewed",

        order: updatedOrder,

        originalFeeInCents,

        currentFeeInCents:
            quote.feeInCents,

        differenceInCents
    };
}

module.exports = {
    ensureValidDeliveryQuote
};

"use strict";

const {

    assertPaymentQuoteAllowed,

    quoteLalamoveForPayment

} = require("./lalamoveCheckoutPreview");

function review(order) {

    return {

        status: "needs_review",

        order
    };
}

function validQuoteId(value) {

    return (

        typeof value === "string" &&

        /^[A-Za-z0-9_-]{1,200}$/.test(value) &&

        !value.startsWith("preview_")
    );
}

async function renewLalamovePaidQuote({

    order,

    Order,

    Delivery,

    storeModel = require("../../models/stores"),

    connection = require("mongoose").connection,

    env = process.env,

    quotePayment = quoteLalamoveForPayment,

    now = Date.now

}) {

    if (

        !order ||

        order.channel !== "online" ||

        order.paymentSchemaVersion !== 2 ||

        order.paymentEnvironment !== "test" ||

        order.paymentStatus !== "paid" ||

        order.status !== "pending" ||

        order.stockReservation?.status !== "reserved" ||

        order.fulfillmentMethod !== "delivery" ||

        order.delivery?.provider !== "lalamove" ||

        order.delivery?.status !== "quoted" ||

        order.delivery?.deliveryId ||

        order.delivery?.reviewReason ||

        !validQuoteId(order.delivery?.quoteId) ||

        String(order.client) !==
            env.MP_TEST_BUYER_CLIENT_ID ||

        String(order.store) !==
            env.MP_TEST_STORE_ID ||

        !Number.isSafeInteger(order.paymentRevision) ||

        typeof order.deliveryFee !== "number" ||

        !Number.isFinite(order.deliveryFee) ||

        order.deliveryFee < 0

    ) {

        return review(order);
    }

    const store =
        await storeModel.findById(order.store);

    const context = {

        env,

        connection,

        store,

        storeId: order.store,

        customerId: order.client
    };

    let settings;

    try {

        settings =
            assertPaymentQuoteAllowed(context);

    } catch {

        return review(order);
    }

    if (await Delivery.exists({

        order: order._id

    })) {

        return review(order);
    }

    const originalExpiration = new Date(

        order.delivery.quoteExpiresAt

    ).getTime();

    if (

        Number.isFinite(originalExpiration) &&

        originalExpiration > now() + 60000

    ) {

        return {

            status: "valid",

            order
        };
    }

    const address = order.customer?.address;

    const dropoffAddress =

        typeof address?.toObject === "function"

            ? address.toObject()

            : address;

    const quote = await quotePayment({

        ...context,

        storeModel,

        dropoffAddress,

        now
    });

    const expiresAt =
        new Date(quote?.expiresAt);

    if (

        quote?.provider !== "lalamove" ||

        quote.environment !== "test" ||

        quote.previewOnly !== false ||

        quote.currency !== "BRL" ||

        quote.settingsRevision !== settings.revision ||

        !validQuoteId(quote.quoteId) ||

        !Number.isSafeInteger(quote.feeInCents) ||

        quote.feeInCents < 0 ||

        !Number.isFinite(expiresAt.getTime()) ||

        expiresAt.getTime() <= now() + 60000

    ) {

        return review(order);
    }

    const currentStore =
        await storeModel.findById(order.store);

    const currentSettings =
        assertPaymentQuoteAllowed({

            ...context,

            store: currentStore
        });

    if (

        currentSettings.revision !== settings.revision ||

        expiresAt.getTime() <= now() + 60000

    ) {

        return review(order);
    }

    const originalFeeInCents =
        Math.round(order.deliveryFee * 100);

    if (!Number.isSafeInteger(originalFeeInCents)) {

        return review(order);
    }

    const differenceInCents =

        quote.feeInCents - originalFeeInCents;

    const filter = {

        _id: order._id,

        client: order.client,

        store: order.store,

        channel: "online",

        paymentSchemaVersion: 2,

        paymentEnvironment: "test",

        paymentStatus: "paid",

        paymentRevision: order.paymentRevision,

        status: "pending",

        fulfillmentMethod: "delivery",

        deliveryFee: order.deliveryFee,

        "stockReservation.status": "reserved",

        "delivery.provider": "lalamove",

        "delivery.status": "quoted",

        "delivery.deliveryId": null,

        "delivery.reviewReason": null,

        "delivery.quoteId": order.delivery.quoteId
    };

    const fields = {

        "delivery.latestQuote": {

            quoteId: quote.quoteId,

            feeInCents: quote.feeInCents,

            expiresAt,

            quotedAt: new Date(now())
        }
    };

    if (differenceInCents !== 0) {

        // Nao modificar o valor pago pelo cliente.

        fields["delivery.status"] =
            "quote_review";

        fields["delivery.reviewReason"] =
            "lalamove_paid_fee_changed";

    } else {

        fields["delivery.quoteId"] =
            quote.quoteId;

        fields["delivery.quoteExpiresAt"] =
            expiresAt;

        fields["delivery.status"] =
            "quoted";

        fields["delivery.reviewReason"] =
            null;
    }

    const updatedOrder =
        await Order.findOneAndUpdate(

            filter,

            {

                $set: fields,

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

        throw Object.assign(

            new Error(
                "Pedido alterado durante a cotacao Lalamove"
            ),

            {

                code: "LALAMOVE_QUOTE_REVISION_CONFLICT",

                statusCode: 409
            }
        );
    }

    return {

        status:

            differenceInCents === 0

                ? "renewed"

                : "needs_review",

        order: updatedOrder,

        originalFeeInCents,

        currentFeeInCents:
            quote.feeInCents,

        differenceInCents
    };
}

module.exports = {

    renewLalamovePaidQuote
};

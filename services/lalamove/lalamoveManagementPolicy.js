"use strict";

const {

    validateEnvironment,

    lalamoveError

} = require("./lalamovePolicy");

const {

    readDeliverySettings

} = require("../delivery/deliverySettingsPolicy");

function managementAllowed({

    env = process.env,

    connection,

    storeId,

    orderId

}) {

    try {

        validateEnvironment(env);

    } catch {

        return false;
    }

    return Boolean(

        env.NODE_ENV === "development" &&

        env.APPROVAL_DATABASE === "eskimo_approval_test" &&

        env.MONGODB_URI ===
            "mongodb://127.0.0.1:27017/eskimo_approval_test" &&

        connection?.readyState === 1 &&

        connection.name === "eskimo_approval_test" &&

        connection.host === "127.0.0.1" &&

        connection.db?.databaseName === "eskimo_approval_test" &&

        env.PAYMENTS_V2_ENABLED === "true" &&

        env.LALAMOVE_SANDBOX_DISPATCH_ENABLED === "true" &&

        env.LALAMOVE_CHECKOUT_PREVIEW_ENABLED === "false" &&

        /^[a-f0-9]{24}$/i.test(String(storeId)) &&

        /^[a-f0-9]{24}$/i.test(String(orderId)) &&

        /^[a-f0-9]{24}$/i.test(
            env.MP_TEST_BUYER_CLIENT_ID || ""
        ) &&

        /^[A-Za-z0-9_-]{1,100}$/.test(
            env.LALAMOVE_PROVIDER_ACCOUNT || ""
        ) &&

        String(storeId) === env.MP_TEST_STORE_ID &&

        String(orderId) === env.LALAMOVE_APPROVAL_ORDER_ID
    );
}

function canDispatch({

    env = process.env,

    connection,

    store,

    order,

    delivery

}) {

    if (!managementAllowed({

        env,

        connection,

        storeId: store?._id,

        orderId: order?._id

    })) {

        return false;
    }

    const settings = readDeliverySettings(store);

    return Boolean(

        store.active === true &&

        settings.provider === "lalamove" &&

        settings.enabled === false &&

        String(order.store) === String(store._id) &&

        String(order.client) === env.MP_TEST_BUYER_CLIENT_ID &&

        order.channel === "online" &&

        order.fulfillmentMethod === "delivery" &&

        order.paymentSchemaVersion === 2 &&

        order.paymentEnvironment === "test" &&

        order.paymentStatus === "paid" &&

        order.status === "preparing" &&

        order.stockReservation?.status === "consumed" &&

        order.delivery?.provider === "lalamove" &&

        order.delivery?.status === "quoted" &&

        !order.delivery?.deliveryId &&

        !delivery
    );
}

const {

    cancellationState

} = require("./lalamoveCancellationPolicy");

function serializeLalamoveDelivery(delivery) {

    if (!delivery) return null;

    const startedAt =
        new Date(delivery.dispatchStartedAt);

    const validDate =
        Number.isFinite(startedAt.getTime());

    return {

        courier:

            delivery.status === "registered" &&

            ["ON_GOING", "PICKED_UP"].includes(
                delivery.providerStatus
            ) &&

            delivery.courier

                ? {

                    name:
                        delivery.courier.name || null,

                    vehicleLicensePlate:
                        delivery.courier.vehicleLicensePlate || null,

                    observedAt:
                        delivery.courier.observedAt || null
                }

                : null,

        cancellationState:
            cancellationState(delivery),

        provider: "lalamove",

        status: delivery.status,

        providerStatus:
            delivery.providerStatus || null,

        providerDeliveryId:
            delivery.providerDeliveryId || null,

        quotedFeeInCents:
            delivery.quotedFeeInCents,

        providerFeeInCents:
            delivery.providerFeeInCents ?? null,

        dispatchStartedAt:

            validDate
                ? startedAt.toISOString()
                : null,

        lastSyncedAt:
            delivery.lastSyncedAt || null,

        reviewReason:
            delivery.reviewReason || null
    };
}

module.exports = {

    managementAllowed,

    canDispatch,

    serializeLalamoveDelivery
};

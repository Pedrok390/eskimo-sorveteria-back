"use strict";

function canCancelDelivery({

    order,

    delivery

}) {

    return Boolean(

        order &&

        delivery &&

        order.channel === "online" &&

        order.fulfillmentMethod === "delivery" &&

        order.paymentSchemaVersion === 2 &&

        order.paymentEnvironment === "test" &&

        order.paymentStatus === "paid" &&

        order.stockReservation?.status === "consumed" &&

        order.status === "preparing" &&

        order.delivery?.provider === "lalamove" &&

        order.delivery?.status === "pending" &&

        delivery.provider === "lalamove" &&

        delivery.environment === "test" &&

        delivery.status === "registered" &&

        delivery.providerStatus === "ASSIGNING_DRIVER" &&

        typeof delivery.providerDeliveryId === "string" &&

        /^[A-Za-z0-9_-]{1,200}$/.test(
            delivery.providerDeliveryId
        ) &&

        order.delivery.deliveryId ===
            delivery.providerDeliveryId &&

        order.delivery.quoteId ===
            delivery.quoteId &&

        String(order._id) ===
            String(delivery.order) &&

        String(order.store) ===
            String(delivery.store) &&

        !delivery.reviewReason &&

        !delivery.lalamoveCancellationRequestedAt
    );
}

function cancellationState(delivery) {

    if (!delivery) return null;

    if (delivery.providerStatus === "CANCELED") {

        return "confirmed";
    }

    if (delivery.lalamoveCancellationRequestedAt) {

        return "pending_review";
    }

    return null;
}

module.exports = {

    canCancelDelivery,

    cancellationState
};

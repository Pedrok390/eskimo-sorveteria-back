"use strict";

const TERMINAL = Object.freeze([

    "COMPLETED",

    "CANCELED",

    "REJECTED",

    "EXPIRED"
]);

const STATUS_MAP = Object.freeze({

    ASSIGNING_DRIVER: "pending",

    ON_GOING: "pickup",

    PICKED_UP: "pickup_complete",

    COMPLETED: "delivered"
});

function deriveSyncResult({

    delivery,

    order,

    result

}) {

    const previous =
        delivery.providerStatus;

    const incoming =
        result.providerStatus;

    let reviewReason =

        delivery.status === "needs_review"

            ? delivery.reviewReason ||
                "lalamove_previous_review"

            : null;

    const supported =

        Object.hasOwn(STATUS_MAP, incoming) ||

        TERMINAL.includes(incoming);

    let providerStatus = supported

        ? incoming

        : previous;

    if (

        !supported ||

        result.reviewRequired === true

    ) {

        reviewReason =
            reviewReason ||
            "lalamove_unsupported_status";
    }

    if (

        TERMINAL.includes(previous) &&

        previous !== incoming

    ) {

        providerStatus = previous;

        reviewReason =
            "lalamove_terminal_status_conflict";
    }

    // Uma desistência antes da coleta pode
    // reiniciar a busca por motorista.
    //
    // Depois da coleta, exigir revisão.

    if (

        (

            previous === "PICKED_UP" ||

            order.status === "out_for_delivery"

        ) &&

        [

            "ASSIGNING_DRIVER",

            "ON_GOING"

        ].includes(incoming)

    ) {

        reviewReason =
            "lalamove_driver_changed_after_pickup";
    }

    if (

        order.paymentStatus !== "paid" ||

        order.stockReservation?.status !== "consumed"

    ) {

        reviewReason =
            reviewReason ||
            "lalamove_financial_review";
    }

    if (

        ![

            "preparing",

            "out_for_delivery",

            "completed"

        ].includes(order.status)

    ) {

        reviewReason =
            reviewReason ||
            "lalamove_operational_review";
    }

    if (

        order.status === "completed" &&

        incoming !== "COMPLETED"

    ) {

        reviewReason =
            reviewReason ||
            "lalamove_completed_order_conflict";
    }

    if (

        result.currency !== "BRL" ||

        !Number.isSafeInteger(result.feeInCents) ||

        result.feeInCents < 0 ||

        result.feeInCents !==
            delivery.quotedFeeInCents

    ) {

        reviewReason =
            reviewReason ||
            "lalamove_provider_fee_changed";
    }

    if (

        [

            "CANCELED",

            "REJECTED",

            "EXPIRED"

        ].includes(incoming)

    ) {

        reviewReason =

            reviewReason ||

            "lalamove_" +
                incoming.toLowerCase();
    }

    if (

        delivery.lalamoveCancellationRequestedAt &&

        providerStatus === "CANCELED" &&

        reviewReason === "lalamove_cancellation_pending"

    ) {

        reviewReason =
            "lalamove_cancellation_confirmed";
    }

    let orderStatus =
        order.status;

    if (!reviewReason) {

        if (

            incoming === "PICKED_UP" &&

            order.status === "preparing"

        ) {

            orderStatus =
                "out_for_delivery";
        }

        if (

            incoming === "COMPLETED" &&

            [

                "preparing",

                "out_for_delivery",

                "completed"

            ].includes(order.status)

        ) {

            orderStatus = "completed";
        }
    }

    return {

        providerStatus,

        deliveryStatus:

            reviewReason

                ? "needs_review"

                : "registered",

        orderDeliveryStatus:

            reviewReason

                ? "delivery_review"

                : STATUS_MAP[incoming],

        orderStatus,

        reviewReason
    };
}

function calculateWaiting({

    delivery,

    now = Date.now()

}) {

    if (

        delivery?.providerStatus !==
            "ASSIGNING_DRIVER" ||

        delivery.status !== "registered"

    ) {

        return {

            waitingMinutes: null,

            warning: null
        };
    }

    if (!delivery.dispatchStartedAt) {

        return {

            waitingMinutes: null,

            warning: null
        };
    }

    const started =

        new Date(
            delivery.dispatchStartedAt
        ).getTime();

    if (

        !Number.isFinite(started) ||

        started > now

    ) {

        return {

            waitingMinutes: null,

            warning: null
        };
    }

    const waitingMinutes =

        Math.floor(
            (now - started) / 60000
        );

    return {

        waitingMinutes,

        warning:

            waitingMinutes >= 10

                ? "critical"

                : waitingMinutes >= 5

                    ? "warning"

                    : null
    };
}

module.exports = {

    TERMINAL,

    deriveSyncResult,

    calculateWaiting
};

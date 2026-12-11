function serializeFactoryDispatch(dispatch) {

    if (!dispatch) {

        return {
            status: "not_sent",
            mode: null,
            simulated: false,
            acceptedByProvider: false
        };
    }

    const mode =
        dispatch.snapshot?.deliveryMode ||
        "unknown";

    return {

        status:
            dispatch.status,
        delivery: serializeFactoryEmailDelivery(dispatch),

        mode,

        simulated:
            mode === "simulation",

        acceptedByProvider:

            mode === "live" &&

            dispatch.status === "accepted",

        orderRevision:
            dispatch.orderRevision,

        settingsRevision:
            dispatch.settingsRevision,

        recipient:
            dispatch.snapshot?.recipient || "",

        filename:
            dispatch.snapshot?.filename || "",

        reservedAt:
            dispatch.reservedAt,

        updatedAt:
            dispatch.updatedAt,

        acceptedAt:
            dispatch.acceptedAt || null,

        providerId:
            dispatch.providerId || "",

        errorCode:
            dispatch.errorCode || ""
    };
}

function serializeFactoryDispatchSummary(dispatch) {

    const data =
        serializeFactoryDispatch(dispatch);

    return {

        status:
            data.status,
        delivery: serializeFactoryEmailDelivery(dispatch),

        mode:
            data.mode || null,

        simulated:
            data.simulated === true,

        acceptedByProvider:
            data.acceptedByProvider === true,

        reservedAt:
            data.reservedAt || null,

        acceptedAt:
            data.acceptedAt || null,

        updatedAt:
            data.updatedAt || null
    };
}

function serializeFactoryEmailDelivery(dispatch) {

    const delivery = dispatch?.delivery;

    if (!delivery) {

        return {

            lastEvent: null,
            checkedAt: null,
            lastAttemptAt: null,
            errorCode: null
        };
    }

    return {

        lastEvent:
            delivery.lastDeliveryEvent || null,

        checkedAt:
            delivery.checkedAt || null,

        lastAttemptAt:
            delivery.lastAttemptAt || null,

        errorCode:
            delivery.errorCode || null
    };
}

module.exports = {
    serializeFactoryDispatch,
    serializeFactoryDispatchSummary,
    serializeFactoryEmailDelivery
};



"use strict";

const Store = require("../../models/stores");

const {
    evaluateOnlineHours
} = require("./onlineHours");

function assertOnlineCheckoutAllowed(
    store,
    now = new Date()
) {

    const status =
        evaluateOnlineHours(store, now);

    if (status.open !== true) {

        const unavailable = [

            "store_inactive",
            "invalid_configuration"

        ].includes(status.reason);

        const message = unavailable

            ? "Loja indisponivel para novos pedidos."

            : status.reason === "manual_closed"

                ? "O recebimento de novos pedidos esta temporariamente suspenso."

                : "A loja esta fechada. Seu carrinho sera preservado.";

        throw Object.assign(

            new Error(message),

            {

                statusCode: 409,

                code: "ONLINE_STORE_CLOSED",

                reason: status.reason
            }
        );
    }

    return status;
}

async function confirmOnlineCheckoutAllowed(

    storeId,

    {

        storeModel = Store,

        clock = () => new Date()

    } = {}

) {

    const store =
        await storeModel.findById(storeId);

    return assertOnlineCheckoutAllowed(

        store,

        clock()
    );
}

function hasStartedOnlinePayment(context) {

    return Boolean(

        context?.attempt?.dispatchStartedAt ||

        context?.attempt?.providerPaymentId ||

        context?.payment?.approvedAt ||

        context?.order?.paidAt ||

        context?.order?.paymentStatus === "paid"
    );
}

module.exports = {

    assertOnlineCheckoutAllowed,

    confirmOnlineCheckoutAllowed,

    hasStartedOnlinePayment
};

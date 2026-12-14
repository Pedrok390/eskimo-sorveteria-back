
"use strict";

const Store = require("../../models/stores");

const {

    assertNewDeliveryAllowed,

    readDeliverySettings,

    deliveryError

} = require("../delivery/deliverySettingsPolicy");

const {
    evaluateOnlineHours
} = require("./onlineHours");

function assertOnlineCheckoutAllowed(
    store,
    now = new Date(),
    checkoutContext = null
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


    // O checkout online atual utiliza entrega.
    // Pagamentos ja enviados continuam consultaveis
    // pelos fluxos existentes de recuperacao.

    const env =
        checkoutContext?.env || process.env;

    const settings =
        readDeliverySettings(store);

    const approvalPhase =

        env.LALAMOVE_CHECKOUT_PAYMENT_ENABLED === "true" &&

        String(store._id) === env.MP_TEST_STORE_ID;

    const requiresLalamove =

        approvalPhase ||

        settings.provider === "lalamove" ||

        checkoutContext?.expectedProvider === "lalamove";

    if (requiresLalamove) {

        if (

            !checkoutContext ||

            checkoutContext.expectedProvider !== "lalamove" ||

            settings.provider !== "lalamove"

        ) {

            throw deliveryError(
                "Checkout de homologacao indisponivel."
            );
        }

        const {

            assertPaymentQuoteAllowed

        } = require(
            "../lalamove/lalamoveCheckoutPreview"
        );

        assertPaymentQuoteAllowed({

            env,

            connection:

                checkoutContext.connection ||

                require("mongoose").connection,

            store,

            storeId: store._id,

            customerId:
                checkoutContext.customerId
        });

    } else {

        assertNewDeliveryAllowed(store);

        if (

            checkoutContext?.expectedProvider &&

            checkoutContext.expectedProvider !==
                settings.provider

        ) {

            throw deliveryError(
                "Configuracao de entrega alterada."
            );
        }
    }

    return status;
}

async function confirmOnlineCheckoutAllowed(

    storeId,

    {

        storeModel = Store,

        clock = () => new Date(),

        checkoutContext = null

    } = {}

) {

    const store =
        await storeModel.findById(storeId);

    return assertOnlineCheckoutAllowed(

        store,

        clock(),

        checkoutContext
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

"use strict";

const {

    deliveryError,

    readDeliverySettings

} = require("./deliverySettingsPolicy");

const {

    quoteForNewDelivery

} = require("./deliveryProvider");

const {

    quoteLalamoveForPayment

} = require("../lalamove/lalamoveCheckoutPreview");

async function quoteForV2Delivery({

    storeId,

    customerId,

    expectedProvider,

    dropoffAddress,

    env = process.env,

    connection = require("mongoose").connection,

    storeModel = require("../../models/stores"),

    quoteStandard = quoteForNewDelivery,

    quoteLalamove = quoteLalamoveForPayment

}) {

    const store =
        await storeModel.findById(storeId);

    const settings =
        readDeliverySettings(store);

    if (

        store?.active !== true ||

        settings.provider !== expectedProvider

    ) {

        throw deliveryError(

            "Configuracao de entrega alterada. Consulte o frete novamente."
        );
    }

    if (settings.provider === "lalamove") {

        return quoteLalamove({

            storeId,

            customerId,

            store,

            dropoffAddress,

            env,

            connection,

            storeModel
        });
    }

    // Preservar exclusivamente o fluxo Uber existente.

    if (settings.provider !== "uber_direct") {

        throw deliveryError(

            "Prestador indisponivel para pagamento."
        );
    }

    const quote = await quoteStandard({

        storeId,

        dropoffAddress,

        storeModel
    });

    if (quote.provider !== expectedProvider) {

        throw deliveryError(

            "Prestador alterado durante a cotacao."
        );
    }

    return quote;
}

module.exports = {

    quoteForV2Delivery
};

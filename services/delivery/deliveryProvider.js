"use strict";

const {

    assertNewDeliveryAllowed,

    deliveryError

} = require("./deliverySettingsPolicy");

async function quoteForNewDelivery({

    storeId,

    dropoffAddress,

    storeModel = require("../../models/stores"),

    quoteUber =
        require("../uber/uberQuotes").createUberQuote

}) {

    const store =
        await storeModel.findById(storeId);

    const settings =
        assertNewDeliveryAllowed(store);

    // Nao utilizar outro prestador automaticamente.

    const quote = await quoteUber({

        storeId,

        dropoffAddress
    });

    const currentStore =
        await storeModel.findById(storeId);

    const current =
        assertNewDeliveryAllowed(currentStore);

    if (

        current.revision !== settings.revision ||

        current.provider !== settings.provider

    ) {

        throw deliveryError(

            "Configuracao de entrega alterada. Consulte o frete novamente."
        );
    }

    return {

        ...quote,

        provider: settings.provider,

        settingsRevision: settings.revision
    };
}

module.exports = {
    quoteForNewDelivery
};

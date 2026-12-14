"use strict";

const {

    deliveryError

} = require("../delivery/deliverySettingsPolicy");

function assertLalamovePayableQuote({

    delivery,

    expiresAt,

    now = Date.now()

}) {

    const expiration =
        new Date(expiresAt).getTime();

    if (

        delivery?.provider !== "lalamove" ||

        typeof delivery.quoteId !== "string" ||

        !/^[A-Za-z0-9_-]{1,200}$/.test(
            delivery.quoteId
        ) ||

        /^(preview_|display_)/.test(
            delivery.quoteId
        ) ||

        !Number.isFinite(expiration) ||

        expiration <= now + 15000

    ) {

        throw deliveryError(
            "Cotacao Lalamove indisponivel para pagamento."
        );
    }

    return true;
}

module.exports = {

    assertLalamovePayableQuote
};

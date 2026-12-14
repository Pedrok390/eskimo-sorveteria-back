
"use strict";

const mongoose = require("mongoose");

const Store = require("../../models/stores");

const {
    getUberAccessToken
} = require("./uberAuth");

const {
    quoteError,
    validateUberQuoteEnvironment,
    normalizeUberAddress,
    normalizeUberQuote
} = require("./uberQuotePolicy");

const UBER_API_URL =
    "https://api.uber.com";

// =====================================
// FORMATAR ENDERECO
// =====================================

function formatUberAddress(address) {

    return JSON.stringify(
        normalizeUberAddress(address)
    );
}

// =====================================
// CRIAR COTACAO
// =====================================

async function createUberQuote({

    storeId,

    dropoffAddress

}) {

    const customerId =
        validateUberQuoteEnvironment();

    if (

        !mongoose.isObjectIdOrHexString(storeId) ||

        !dropoffAddress

    ) {

        throw quoteError(
            "Loja ou endereco de entrega invalido.",
            400,
            "UBER_ADDRESS_INVALID"
        );
    }

    const store = await Store.findById(storeId);

    if (!store || !store.active) {

        throw quoteError(
            "Loja nao encontrada ou inativa.",
            404,
            "UBER_STORE_INVALID"
        );
    }

    const pickupAddress =
        formatUberAddress(store.address);

    const destinationAddress =
        formatUberAddress(dropoffAddress);

    const token =
        await getUberAccessToken();

    let response;
    let data;

    try {

        response = await fetch(

            UBER_API_URL +

                "/v1/customers/" +

                encodeURIComponent(customerId) +

                "/delivery_quotes",

            {
                method: "POST",

                headers: {

                    Authorization: "Bearer " + token,

                    "Content-Type": "application/json",

                    Accept: "application/json"
                },

                body: JSON.stringify({

                    pickup_address: pickupAddress,

                    dropoff_address: destinationAddress
                }),

                signal: AbortSignal.timeout(15000)
            }
        );

        data = await response.json();

    } catch {

        throw quoteError(
            "Falha de comunicacao com a Uber.",
            502,
            "UBER_QUOTE_COMMUNICATION_FAILED"
        );
    }

    if (!response.ok) {

        const code = data?.code || data?.error;

        const safeCode =

            typeof code === "string" &&

            /^[a-zA-Z0-9_-]{1,80}$/.test(code)

                ? code

                : "unknown";

        const error = quoteError(

            "Erro na cotacao Uber (" +

                response.status +

                "): " +

                safeCode,

            502,

            safeCode
        );

        error.providerStatus = response.status;

        throw error;
    }

    return normalizeUberQuote(data);
}

module.exports = {

    createUberQuote,

    formatUberAddress
};

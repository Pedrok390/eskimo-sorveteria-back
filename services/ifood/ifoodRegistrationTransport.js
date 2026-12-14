"use strict";

const {

    ifoodError,

    validateMerchantId

} = require("./ifoodPolicy");

const UUID_PATTERN =
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function normalizeTrackingUrl(value) {

    if (
        typeof value !== "string" ||
        value.length > 2048
    ) {
        return null;
    }

    try {

        const url = new URL(value);

        if (

            url.protocol !== "https:" ||

            url.hostname !== "meupedido.ifood.com.br" ||

            url.username ||

            url.password ||

            url.port

        ) {

            return null;
        }

        return url.href;

    } catch {

        return null;
    }
}

function normalizeRegistrationResponse(data) {

    if (

        typeof data?.id !== "string" ||

        !UUID_PATTERN.test(data.id)

    ) {

        throw ifoodError(
            "IFOOD_REGISTRATION_RESPONSE_INVALID"
        );
    }

    return {

        providerOrderId: data.id.toLowerCase(),

        trackingUrl:
            normalizeTrackingUrl(data.trackingUrl)
    };
}

// O transporte exige injecao explicita.
// Nao utiliza global.fetch automaticamente.

function createRegistrationTransport({

    fetchImpl,

    getAccessToken

}) {

    if (

        typeof fetchImpl !== "function" ||

        typeof getAccessToken !== "function"

    ) {

        throw ifoodError(
            "IFOOD_TRANSPORT_INVALID",
            503
        );
    }

    return async function register(prepared) {

        const merchantId =
            validateMerchantId(prepared.merchantId);

        if (

            prepared.provider !== "ifood" ||

            prepared.environment !== "test" ||

            prepared.method !== "POST" ||

            prepared.dispatchAllowed !== false ||

            !prepared.body ||

            Object.hasOwn(prepared.body, "payments")

        ) {

            throw ifoodError(
                "IFOOD_REGISTRATION_INVALID",
                409
            );
        }

        const token = await getAccessToken();

        if (
            typeof token !== "string" ||
            !token.trim()
        ) {

            throw ifoodError(
                "IFOOD_TOKEN_INVALID"
            );
        }

        let response;

        try {

            response = await fetchImpl(

                "https://merchant-api.ifood.com.br" +

                    "/shipping/v1.0/merchants/" +

                    encodeURIComponent(merchantId) +

                    "/orders",

                {

                    method: "POST",

                    headers: {

                        Authorization:
                            "Bearer " + token,

                        "Content-Type":
                            "application/json",

                        Accept:
                            "application/json"
                    },

                    body: JSON.stringify(
                        prepared.body
                    ),

                    redirect: "error",

                    signal:
                        AbortSignal.timeout(15000)
                }
            );

        } catch {

            throw ifoodError(
                "IFOOD_REGISTRATION_UNCERTAIN"
            );
        }

        // Nunca reenviar automaticamente um POST.

        if (response.status !== 202) {

            throw ifoodError(

                "IFOOD_REGISTRATION_NOT_CONFIRMED",

                502,

                response.status
            );
        }

        let data;

        try {

            data = await response.json();

        } catch {

            throw ifoodError(

                "IFOOD_REGISTRATION_RESPONSE_INVALID",

                502,

                202
            );
        }

        return {

            ...normalizeRegistrationResponse(data),

            providerHttpStatus: 202
        };
    };
}

module.exports = {

    normalizeTrackingUrl,

    normalizeRegistrationResponse,

    createRegistrationTransport
};

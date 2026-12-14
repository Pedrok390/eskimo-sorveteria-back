"use strict";

const {

    ifoodError,

    validateIfoodEnvironment,

    validateMerchantId,

    validateCoordinates,

    normalizeIfoodQuote

} = require("./ifoodPolicy");

const BASE_URL =
    "https://merchant-api.ifood.com.br";

function createIfoodClient({

    env = process.env,

    fetchImpl = globalThis.fetch,

    now = Date.now

} = {}) {

    const configuration =
        validateIfoodEnvironment(env);

    let cachedToken = null;

    let tokenExpiresAt = 0;

    let pendingAuthentication = null;

    // =================================
    // REQUISICAO HTTP
    // =================================

    async function request(url, options) {

        try {

            return await fetchImpl(
                BASE_URL + url,
                {
                    ...options,

                    redirect: "error",

                    signal:
                        AbortSignal.timeout(15000)
                }
            );

        } catch {

            throw ifoodError(
                "IFOOD_COMMUNICATION_FAILED"
            );
        }
    }

    async function readJson(response) {

        try {

            return await response.json();

        } catch {

            throw ifoodError(
                "IFOOD_RESPONSE_INVALID"
            );
        }
    }

    // =================================
    // AUTENTICAR
    // =================================

    async function authenticate() {

        const response = await request(

            "/authentication/v1.0/oauth/token",

            {

                method: "POST",

                headers: {

                    "Content-Type":
                        "application/x-www-form-urlencoded",

                    Accept: "application/json"
                },

                body: new URLSearchParams({

                    grantType:
                        "client_credentials",

                    clientId:
                        configuration.clientId,

                    clientSecret:
                        configuration.clientSecret
                })
            }
        );

        if (!response.ok) {

            throw ifoodError(

                "IFOOD_AUTHENTICATION_FAILED",

                502,

                response.status
            );
        }

        const data = await readJson(response);

        if (

            typeof data?.accessToken !== "string" ||

            !data.accessToken.trim() ||

            !Number.isSafeInteger(data.expiresIn) ||

            data.expiresIn <= 0

        ) {

            throw ifoodError(
                "IFOOD_TOKEN_INVALID"
            );
        }

        cachedToken = data.accessToken;

        tokenExpiresAt =

            now() +

            Math.max(0, data.expiresIn - 60) * 1000;

        return cachedToken;
    }

    // =================================
    // CACHE E CONTROLE DE CONCORRENCIA
    // =================================

    async function getAccessToken() {

        validateIfoodEnvironment(env);

        if (

            cachedToken &&

            now() < tokenExpiresAt

        ) {

            return cachedToken;
        }

        if (!pendingAuthentication) {

            pendingAuthentication =

                authenticate().finally(() => {

                    pendingAuthentication = null;
                });
        }

        return pendingAuthentication;
    }

    // =================================
    // CONSULTA AUTENTICADA
    // =================================

    async function get(url) {

        let token = await getAccessToken();

        let response;

        for (let attempt = 0; attempt < 2; attempt++) {

            response = await request(

                url,

                {

                    method: "GET",

                    headers: {

                        Authorization:
                            "Bearer " + token,

                        Accept:
                            "application/json"
                    }
                }
            );

            if (

                response.status !== 401 ||

                attempt === 1

            ) {

                break;
            }

            if (cachedToken === token) {

                cachedToken = null;

                tokenExpiresAt = 0;
            }

            token = await getAccessToken();
        }

        if (!response.ok) {

            throw ifoodError(

                "IFOOD_REQUEST_FAILED",

                502,

                response.status
            );
        }

        return readJson(response);
    }

    // =================================
    // MERCHANTS AUTORIZADOS
    // =================================

    async function listMerchants() {

        const data = await get(

            "/merchant/v1.0/merchants?page=1&size=100"
        );

        if (!Array.isArray(data)) {

            throw ifoodError(
                "IFOOD_MERCHANT_RESPONSE_INVALID"
            );
        }

        return data.map(merchant => ({

            id: merchant.id,

            name: merchant.name
        }));
    }

    async function getMerchant(merchantId) {

        const id =
            validateMerchantId(merchantId);

        const data = await get(

            "/merchant/v1.0/merchants/" +
                encodeURIComponent(id)
        );

        if (

            data?.id !== id ||

            !/^Teste.*SHP/i.test(data.name || "")

        ) {

            throw ifoodError(
                "IFOOD_TEST_MERCHANT_INVALID"
            );
        }

        return data;
    }

    // =================================
    // COTAR ENTREGA OFF PLATFORM
    // =================================

    async function createQuote({

        merchantId,

        latitude,

        longitude

    }) {

        const id =
            validateMerchantId(merchantId);

        const coordinates =
            validateCoordinates(
                latitude,
                longitude
            );

        const query = new URLSearchParams({

            latitude:
                String(coordinates.latitude),

            longitude:
                String(coordinates.longitude)
        });

        const data = await get(

            "/shipping/v1.0/merchants/" +

                encodeURIComponent(id) +

                "/deliveryAvailabilities?" +

                query.toString()
        );

        return {

            ...normalizeIfoodQuote(data, now()),

            merchantId: id,

            coordinates: {
                latitude: coordinates.latitude,
                longitude: coordinates.longitude
            }
        };
    }

    return {

        getAccessToken,

        listMerchants,

        getMerchant,

        createQuote
    };
}

module.exports = {
    createIfoodClient
};

"use strict";

const {
    createHmac,
    randomUUID
} = require("node:crypto");

const {
    BASE_URL,
    MARKET,
    THERMAL_BAG,
    lalamoveError,
    validateEnvironment,
    prepareQuote,
    normalizeQuote
} = require("./lalamovePolicy");

function createLalamoveClient({

    env = process.env,

    fetchImpl = globalThis.fetch,

    now = Date.now

} = {}) {

    validateEnvironment(env);

    async function request(
        method,
        endpoint,
        payload
    ) {

        const credentials =
            validateEnvironment(env);

        const allowed =

            (
                method === "GET" &&
                endpoint === "/v3/cities"
            ) ||

            (
                method === "POST" &&
                endpoint === "/v3/quotations"
            );

        if (!allowed) {

            throw lalamoveError(
                "LALAMOVE_OPERATION_BLOCKED",
                403
            );
        }

        const body = payload

            ? JSON.stringify(payload)

            : "";

        const timestamp =
            String(now());

        const rawSignature = [

            timestamp,

            method,

            endpoint,

            "",

            body

        ].join("\r\n");

        const signature = createHmac(

            "sha256",

            credentials.apiSecret

        )
            .update(rawSignature)
            .digest("hex");

        let response;

        try {

            response = await fetchImpl(

                BASE_URL + endpoint,

                {

                    method,

                    headers: {

                        Authorization:

                            "hmac " +
                            credentials.apiKey +
                            ":" +
                            timestamp +
                            ":" +
                            signature,

                        Market: MARKET,

                        "Request-ID":
                            randomUUID(),

                        "Content-Type":
                            "application/json",

                        Accept:
                            "application/json"
                    },

                    ...(payload
                        ? { body }
                        : {}),

                    redirect: "error",

                    signal:
                        AbortSignal.timeout(20000)
                }
            );

        } catch {

            throw lalamoveError(
                "LALAMOVE_COMMUNICATION_FAILED"
            );
        }

        if (!response.ok) {

            throw lalamoveError(

                "LALAMOVE_REQUEST_FAILED",

                502,

                response.status
            );
        }

        let result;

        try {

            result = await response.json();

        } catch {

            throw lalamoveError(
                "LALAMOVE_RESPONSE_INVALID"
            );
        }

        return result.data;
    }

    async function listCities() {

        const cities = await request(

            "GET",

            "/v3/cities"
        );

        if (!Array.isArray(cities)) {

            throw lalamoveError(
                "LALAMOVE_CITIES_INVALID"
            );
        }

        return cities;
    }

    async function getRioServices() {

        const cities =
            await listCities();

        const rio = cities.find(
            city =>

                String(city?.locode || "")
                    .replace(/\s/g, "")
                    .toUpperCase() === "BRRIO"
        );

        if (!Array.isArray(rio?.services)) {

            throw lalamoveError(
                "LALAMOVE_RIO_UNAVAILABLE"
            );
        }

        return rio.services;
    }

    async function createQuote(input) {

        const prepared =
            prepareQuote(input);

        const result = await request(

            "POST",

            "/v3/quotations",

            prepared
        );

        return normalizeQuote(

            result,

            prepared.data,

            now()
        );
    }

    return Object.freeze({

        listCities,

        getRioServices,

        createQuote
    });
}

module.exports = {
    createLalamoveClient
};

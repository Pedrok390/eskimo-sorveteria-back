"use strict";

const {

    createHmac,

    randomUUID

} = require("node:crypto");

const {

    validateEnvironment,

    lalamoveError

} = require("./lalamovePolicy");

const {

    createLalamoveOrderTransport

} = require("./lalamoveOrderTransport");

const BASE_URL =
    "https://rest.sandbox.lalamove.com";

const ACTIVE_STATUSES = Object.freeze([

    "ON_GOING",

    "PICKED_UP"
]);

function validId(value) {

    return (

        typeof value === "string" &&

        /^[A-Za-z0-9_-]{1,200}$/.test(value)
    );
}

function safeText(value, maximum) {

    if (

        typeof value !== "string" ||

        !value.trim() ||

        value.length > maximum ||

        /[\u0000-\u001f\u007f-\u009f]/.test(value)

    ) {

        return null;
    }

    return value.trim();
}

function normalizeCourier(data, driverId, now = Date.now()) {

    if (

        !validId(driverId) ||

        data?.driverId !== driverId

    ) {

        return null;
    }

    const name =
        safeText(data.name, 120);

    const rawPlate =
        safeText(data.plateNumber, 24);

    const vehicleLicensePlate =

        rawPlate &&

        /^[A-Za-z0-9* -]+$/.test(rawPlate)

            ? rawPlate

            : null;

    if (!name && !vehicleLicensePlate) {

        return null;
    }

    // Nao armazenar telefone, coordenadas,
    // foto externa ou identificador do motorista.

    return {

        name,

        vehicleLicensePlate,

        observedAt: new Date(now)
    };
}

function createLalamoveCourierTransport({

    env = process.env,

    fetchImpl,

    now = Date.now

}) {

    if (typeof fetchImpl !== "function") {

        throw new Error(
            "LALAMOVE_COURIER_FETCH_INVALID"
        );
    }

    function guard() {

        const credentials =
            validateEnvironment(env);

        if (

            env.NODE_ENV !== "development" ||

            env.LALAMOVE_SANDBOX_DISPATCH_ENABLED !== "true"

        ) {

            throw lalamoveError(

                "LALAMOVE_COURIER_ENVIRONMENT_BLOCKED",

                503
            );
        }

        return credentials;
    }

    async function getDriver({

        providerOrderId,

        driverId

    }) {

        const credentials = guard();

        if (

            !validId(providerOrderId) ||

            !validId(driverId)

        ) {

            return null;
        }

        const endpoint =

            "/v3/orders/" +

            providerOrderId +

            "/drivers/" +

            driverId;

        const timestamp =
            String(now());

        const canonical = [

            timestamp,

            "GET",

            endpoint,

            "",

            ""

        ].join(
            String.fromCharCode(13, 10)
        );

        const signature = createHmac(

            "sha256",

            credentials.apiSecret

        )
            .update(canonical, "utf8")
            .digest("hex");

        const response = await fetchImpl(

            BASE_URL + endpoint,

            {

                method: "GET",

                headers: {

                    Authorization:

                        "hmac " +

                        credentials.apiKey +

                        ":" +

                        timestamp +

                        ":" +

                        signature,

                    Market: "BR",

                    "Request-ID": randomUUID(),

                    "Content-Type":
                        "application/json"
                },

                redirect: "error",

                signal:
                    AbortSignal.timeout(20000)
            }
        );

        // A API pode retornar 403 quando os
        // dados do motorista estao indisponiveis.

        if (response.status !== 200) {

            return null;
        }

        const payload =
            await response.json();

        return normalizeCourier(

            payload?.data,

            driverId,

            now()
        );
    }

    async function getOrder(identity) {

        guard();

        let rawOrder = null;

        const expectedUrl =

            BASE_URL +

            "/v3/orders/" +

            identity.providerOrderId;

        // Reutilizar o transporte original,
        // capturando apenas os dados necessarios.

        const transport =
            createLalamoveOrderTransport({

                env,

                now,

                async fetchImpl(url, options) {

                    if (

                        String(url) !== expectedUrl ||

                        options?.method !== "GET"

                    ) {

                        throw lalamoveError(

                            "LALAMOVE_COURIER_OPERATION_BLOCKED",

                            403
                        );
                    }

                    const response =
                        await fetchImpl(url, options);

                    return new Proxy(response, {

                        get(target, property) {

                            if (property === "json") {

                                return async () => {

                                    const result =
                                        await target.json();

                                    rawOrder =
                                        result?.data || null;

                                    return result;
                                };
                            }

                            const value = Reflect.get(

                                target,

                                property,

                                target
                            );

                            return typeof value === "function"

                                ? value.bind(target)

                                : value;
                        }
                    });
                }
            });

        const result =
            await transport.getOrder(identity);

        const safeResult = {

            ...result,

            courier: null
        };

        if (

            result.provider !== "lalamove" ||

            result.environment !== "test" ||

            result.providerOrderId !==
                identity.providerOrderId ||

            result.quoteId !== identity.quoteId ||

            result.reviewRequired === true ||

            !ACTIVE_STATUSES.includes(
                result.providerStatus
            ) ||

            rawOrder?.orderId !==
                identity.providerOrderId ||

            rawOrder?.quotationId !==
                identity.quoteId ||

            !validId(rawOrder?.driverId)

        ) {

            return safeResult;
        }

        try {

            safeResult.courier =
                await getDriver({

                    providerOrderId:
                        identity.providerOrderId,

                    driverId:
                        rawOrder.driverId
                });

        } catch {

            // A falha dos dados complementares
            // nao deve impedir a sincronizacao
            // do estado principal da entrega.

            safeResult.courier = null;
        }

        return safeResult;
    }

    return Object.freeze({
        getOrder
    });
}

module.exports = {

    ACTIVE_STATUSES,

    normalizeCourier,

    createLalamoveCourierTransport
};

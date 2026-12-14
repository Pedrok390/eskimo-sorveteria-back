"use strict";

const {

    managementAllowed

} = require("./lalamoveManagementPolicy");

const {

    TERMINAL

} = require("./lalamoveSyncPolicy");

const {

    lalamoveError

} = require("./lalamovePolicy");

const INTERVAL_MS = 30000;

const MAX_DELAY_MS = 300000;

function nextDelay(failures) {

    if (

        !Number.isSafeInteger(failures) ||

        failures < 0

    ) {

        throw new Error(
            "LALAMOVE_MONITOR_DELAY_INVALID"
        );
    }

    return Math.min(

        INTERVAL_MS * 2 ** Math.min(failures, 4),

        MAX_DELAY_MS
    );
}

// =====================================
// TRANSPORTE EXCLUSIVAMENTE DE LEITURA
// =====================================

function createReadOnlyFetch(fetchImpl) {

    if (typeof fetchImpl !== "function") {

        throw new Error(
            "LALAMOVE_MONITOR_FETCH_INVALID"
        );
    }

    return async function readOnlyFetch(
        input,
        options = {}
    ) {

        const url = new URL(input);

        if (

            url.origin !==
                "https://rest.sandbox.lalamove.com" ||

            url.username ||

            url.password ||

            url.search ||

            url.hash ||

            options.method !== "GET" ||

            options.body != null ||

            !/^\/v3\/orders\/[A-Za-z0-9_-]{1,200}(?:\/drivers\/[A-Za-z0-9_-]{1,200})?$/
                .test(url.pathname)

        ) {

            throw lalamoveError(

                "LALAMOVE_MONITOR_OPERATION_BLOCKED",

                403
            );
        }

        return fetchImpl(

            input,

            {

                ...options,

                redirect: "error"
            }
        );
    };
}

// =====================================
// MONITORAMENTO DO PEDIDO AUTORIZADO
// =====================================

function createLalamoveMonitor({

    mongoose,

    Delivery,

    syncService,

    env = process.env

}) {

    if (typeof syncService?.sync !== "function") {

        throw new Error(
            "LALAMOVE_MONITOR_SYNC_INVALID"
        );
    }

    let running = false;

    function guard() {

        if (

            env.LALAMOVE_MONITOR_ENABLED !== "true" ||

            !managementAllowed({

                env,

                connection:
                    mongoose.connection,

                storeId:
                    env.MP_TEST_STORE_ID,

                orderId:
                    env.LALAMOVE_APPROVAL_ORDER_ID
            })

        ) {

            throw lalamoveError(

                "LALAMOVE_MONITOR_ENVIRONMENT_BLOCKED",

                503
            );
        }
    }

    async function tick() {

        guard();

        if (running) {

            return {

                state: "busy"
            };
        }

        running = true;

        try {

            const orderId =
                env.LALAMOVE_APPROVAL_ORDER_ID;

            const storeId =
                env.MP_TEST_STORE_ID;

            const delivery =
                await Delivery.findOne({

                    order: orderId,

                    store: storeId,

                    provider: "lalamove",

                    environment: "test",

                    providerAccount:
                        env.LALAMOVE_PROVIDER_ACCOUNT

                }).lean();

            if (!delivery) {

                return {

                    state: "idle"
                };
            }

            if (

                TERMINAL.includes(
                    delivery.providerStatus
                )

            ) {

                return {

                    state: "terminal",

                    providerStatus:
                        delivery.providerStatus
                };
            }

            if (

                !["registered", "needs_review"]
                    .includes(delivery.status) ||

                typeof delivery.providerDeliveryId !==
                    "string" ||

                !/^[A-Za-z0-9_-]{1,200}$/.test(
                    delivery.providerDeliveryId
                )

            ) {

                return {

                    state: "awaiting_review"
                };
            }

            guard();

            const updated =
                await syncService.sync({

                    orderId,

                    storeId
                });

            return {

                state: "synchronized",

                providerStatus:
                    updated.providerStatus,

                status:
                    updated.status
            };

        } finally {

            running = false;
        }
    }

    return Object.freeze({
        tick
    });
}

module.exports = {

    INTERVAL_MS,

    MAX_DELAY_MS,

    nextDelay,

    createReadOnlyFetch,

    createLalamoveMonitor
};

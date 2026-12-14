"use strict";

const {

    setTimeout: sleep

} = require("node:timers/promises");

const {

    validateEnvironment

} = require(
    "../services/lalamove/lalamovePolicy"
);

const {

    createLalamoveCourierTransport

} = require(
    "../services/lalamove/lalamoveCourier"
);

const {

    createLalamoveSyncService

} = require(
    "../services/lalamove/lalamoveSyncService"
);

const {

    createReadOnlyFetch,

    createLalamoveMonitor,

    nextDelay

} = require(
    "../services/lalamove/lalamoveMonitor"
);

const DATABASE = "eskimo_approval_test";

const URI =
    "mongodb://127.0.0.1:27017/" + DATABASE;

function safeCode(error) {

    const code =
        error?.code || error?.name || "";

    return (

        typeof code === "string" &&

        /^[A-Za-z0-9_]{1,100}$/.test(code)

    )

        ? code

        : "MONITOR_ERROR";
}

async function main() {

    const args =
        process.argv.slice(2);

    if (

        args.length !== 1 ||

        !["--once", "--watch"].includes(args[0])

    ) {

        throw new Error(
            "Use --once ou --watch explicitamente"
        );
    }

    require("dotenv").config({
        quiet: true
    });

    const env = process.env;

    validateEnvironment(env);

    // Bloquear antes de conectar ao MongoDB.

    if (

        env.NODE_ENV !== "development" ||

        env.APPROVAL_DATABASE !== DATABASE ||

        env.MONGODB_URI !== URI ||

        env.LALAMOVE_MONITOR_ENABLED !== "true" ||

        env.LALAMOVE_SANDBOX_DISPATCH_ENABLED !== "true" ||

        env.LALAMOVE_CHECKOUT_PREVIEW_ENABLED !== "false" ||

        env.PAYMENTS_V2_ENABLED !== "true" ||

        !/^[a-f0-9]{24}$/i.test(
            env.MP_TEST_STORE_ID || ""
        ) ||

        !/^[a-f0-9]{24}$/i.test(
            env.MP_TEST_BUYER_CLIENT_ID || ""
        ) ||

        !/^[a-f0-9]{24}$/i.test(
            env.LALAMOVE_APPROVAL_ORDER_ID || ""
        ) ||

        !/^[A-Za-z0-9_-]{1,100}$/.test(
            env.LALAMOVE_PROVIDER_ACCOUNT || ""
        )

    ) {

        throw new Error(
            "LALAMOVE_MONITOR_ENVIRONMENT_BLOCKED"
        );
    }

    const mongoose = require("mongoose");

    mongoose.set("autoIndex", false);

    mongoose.set("autoCreate", false);

    const Order = require("../models/orders");

    const Delivery = require("../models/deliveries");

    const stop = new AbortController();

    function requestStop() {

        stop.abort();
    }

    process.on("SIGINT", requestStop);

    process.on("SIGTERM", requestStop);

    try {

        await mongoose.connect(URI, {

            autoIndex: false,

            autoCreate: false,

            serverSelectionTimeoutMS: 5000
        });

        const transport =
            createLalamoveCourierTransport({

                env,

                fetchImpl: createReadOnlyFetch(

                    globalThis.fetch.bind(globalThis)
                )
            });

        const syncService =
            createLalamoveSyncService({

                mongoose,

                Order,

                Delivery,

                transport,

                env
            });

        const monitor =
            createLalamoveMonitor({

                mongoose,

                Delivery,

                syncService,

                env
            });

        const {

            createWebhookProcessor

        } = require(
            "../services/lalamove/lalamoveWebhookProcessor"
        );

        const processor =
            createWebhookProcessor({

                mongoose,

                Delivery,

                monitor,

                env
            });

        let failures = 0;

        console.log(
            "[OK] Monitor Sandbox somente leitura externa"
        );

        while (!stop.signal.aborted) {

            try {

                const result =
                    env.LALAMOVE_WEBHOOK_ENABLED === "true"

                        ? await processor.tick()

                        : await monitor.tick();

                failures = 0;

                console.log(

                    "[MONITOR]",

                    new Date().toISOString(),

                    result
                );

            } catch (error) {

                failures++;

                console.error(

                    "[MONITOR]",

                    safeCode(error),

                    "Falhas consecutivas:",

                    failures
                );

                if (args[0] === "--once") {

                    throw error;
                }
            }

            if (args[0] === "--once") {

                break;
            }

            if (stop.signal.aborted) {

                break;
            }

            try {

                await sleep(

                    nextDelay(failures),

                    undefined,

                    {

                        signal: stop.signal
                    }
                );

            } catch (error) {

                if (error.name !== "AbortError") {

                    throw error;
                }
            }
        }

    } finally {

        process.removeListener(
            "SIGINT",
            requestStop
        );

        process.removeListener(
            "SIGTERM",
            requestStop
        );

        await mongoose.disconnect();

        console.log("[OK] Monitor encerrado");
    }
}

if (require.main === module) {

    main().catch(error => {

        console.error(

            "[ERRO]",

            safeCode(error),

            "Monitor interrompido."
        );

        process.exitCode = 1;
    });
}

module.exports = { main };

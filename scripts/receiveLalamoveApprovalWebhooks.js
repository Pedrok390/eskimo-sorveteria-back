"use strict";

const DATABASE =
    "eskimo_approval_test";

const URI =
    "mongodb://127.0.0.1:27017/" + DATABASE;

const HOST = "127.0.0.1";

const PORT = 3012;

async function main() {

    if (

        process.argv.length !== 3 ||

        process.argv[2] !== "--local"

    ) {

        throw new Error(
            "LALAMOVE_WEBHOOK_EXPLICIT_LOCAL_REQUIRED"
        );
    }

    require("dotenv").config({

        quiet: true
    });

    const env = process.env;

    const {

        validateEnvironment

    } = require(
        "../services/lalamove/lalamovePolicy"
    );

    validateEnvironment(env);

    if (

        env.NODE_ENV !== "development" ||

        env.APPROVAL_DATABASE !== DATABASE ||

        env.MONGODB_URI !== URI ||

        env.LALAMOVE_WEBHOOK_ENABLED !== "true" ||

        env.LALAMOVE_SANDBOX_DISPATCH_ENABLED !== "true" ||

        env.LALAMOVE_CHECKOUT_PREVIEW_ENABLED !== "false" ||

        env.PAYMENTS_V2_ENABLED !== "true"

    ) {

        throw new Error(
            "LALAMOVE_WEBHOOK_ENVIRONMENT_BLOCKED"
        );
    }

    const mongoose = require("mongoose");

    mongoose.set("autoIndex", false);

    mongoose.set("autoCreate", false);

    const Delivery =
        require("../models/deliveries");

    const {

        webhookAllowed,

        createLalamoveWebhookApp

    } = require(
        "../services/lalamove/lalamoveWebhookHttp"
    );

    let server;

    let stopping = false;

    async function stop() {

        if (stopping) return;

        stopping = true;

        if (server) {

            await new Promise(resolve => {

                server.close(resolve);
            });
        }

        await mongoose.disconnect();
    }

    try {

        await mongoose.connect(URI, {

            autoIndex: false,

            autoCreate: false,

            serverSelectionTimeoutMS: 5000
        });

        if (!webhookAllowed({

            mongoose,

            env

        })) {

            throw new Error(
                "LALAMOVE_WEBHOOK_ENVIRONMENT_BLOCKED"
            );
        }

        const app =
            createLalamoveWebhookApp({

                mongoose,

                Delivery,

                env
            });

        server = await new Promise((resolve, reject) => {

            const listener = app.listen(

                PORT,

                HOST,

                () => resolve(listener)
            );

            listener.once("error", reject);
        });

        server.requestTimeout = 15000;

        server.headersTimeout = 10000;

        process.once("SIGINT", () => {

            stop().catch(() => {

                process.exitCode = 1;
            });
        });

        process.once("SIGTERM", () => {

            stop().catch(() => {

                process.exitCode = 1;
            });
        });

        console.log(

            "[OK] Webhook local:",

            "http://127.0.0.1:3012/webhooks/lalamove"
        );

        console.log(
            "[OK] Nenhuma interface publica habilitada"
        );

    } catch (error) {

        await stop();

        throw error;
    }
}

if (require.main === module) {

    main().catch(() => {

        console.error(
            "[ERRO] Receptor Lalamove interrompido."
        );

        process.exitCode = 1;
    });
}

module.exports = { main };

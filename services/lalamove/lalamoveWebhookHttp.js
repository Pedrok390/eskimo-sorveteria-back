"use strict";

const express = require("express");

const {

    managementAllowed

} = require("./lalamoveManagementPolicy");

const {

    WEBHOOK_PATH

} = require("./lalamoveWebhookPolicy");

const {

    createLalamoveWebhookInbox

} = require("./lalamoveWebhookInbox");

function webhookAllowed({

    mongoose,

    env

}) {

    return (

        env.LALAMOVE_WEBHOOK_ENABLED === "true" &&

        managementAllowed({

            env,

            connection: mongoose.connection,

            orderId:
                env.LALAMOVE_APPROVAL_ORDER_ID,

            storeId:
                env.MP_TEST_STORE_ID
        })
    );
}

function createLalamoveWebhookApp({

    mongoose,

    Delivery,

    env = process.env,

    now = Date.now

}) {

    const app = express();

    app.disable("x-powered-by");

    app.set("case sensitive routing", true);

    app.set("strict routing", true);

    const inbox =
        createLalamoveWebhookInbox({

            mongoose,

            Delivery,

            env,

            now
        });

    function guard(req, res, next) {

        res.set("Cache-Control", "no-store");

        if (

            req.originalUrl !== WEBHOOK_PATH

        ) {

            return res.sendStatus(404);
        }

        if (!webhookAllowed({

            mongoose,

            env

        })) {

            return res.sendStatus(503);
        }

        const hasBody =

            Number(
                req.headers["content-length"] || 0
            ) > 0 ||

            Boolean(
                req.headers["transfer-encoding"]
            );

        if (

            hasBody &&

            !req.is("application/json")

        ) {

            return res.sendStatus(415);
        }

        return next();
    }

    app.post(

        WEBHOOK_PATH,

        guard,

        express.json({

            limit: "96kb",

            strict: true,

            inflate: false
        }),

        async (req, res) => {

            try {

                if (!webhookAllowed({

                    mongoose,

                    env

                })) {

                    return res.sendStatus(503);
                }

                // Verificacao inicial da conexao.
                // Nao cria registros nem entregas.

                if (

                    req.body == null ||

                    (

                        typeof req.body === "object" &&

                        !Array.isArray(req.body) &&

                        Object.keys(req.body).length === 0
                    )

                ) {

                    return res.status(200).send({

                        received: true
                    });
                }

                const result =
                    await inbox.receive(req.body);

                // Confirmar recebimento somente
                // apos persistencia ou deduplicacao.

                if (![

                    "persisted",

                    "duplicate",

                    "ignored"

                ].includes(result.state)) {

                    return res.sendStatus(503);
                }

                return res.status(200).send({

                    received: true
                });

            } catch (error) {

                const invalidAuth =

                    error.code ===
                        "LALAMOVE_WEBHOOK_AUTH_INVALID";

                const invalidPayload = [

                    "LALAMOVE_WEBHOOK_TIMESTAMP_INVALID",

                    "LALAMOVE_WEBHOOK_PAYLOAD_INVALID",

                    "LALAMOVE_WEBHOOK_MARKET_INVALID"

                ].includes(error.code);

                const tooLarge =

                    error.code ===
                        "LALAMOVE_WEBHOOK_PAYLOAD_TOO_LARGE";

                const status =

                    invalidAuth ? 401 :

                    invalidPayload ? 400 :

                    tooLarge ? 413 :

                    503;

                // Nao registrar payload,
                // assinatura ou credenciais.

                return res.status(status).send({

                    received: false
                });
            }
        }
    );

    app.use((req, res) => {

        res.sendStatus(404);
    });

    app.use((error, req, res, next) => {

        if (res.headersSent) {

            return next(error);
        }

        const status =

            error.type === "entity.too.large"

                ? 413

                : error.type === "encoding.unsupported"

                    ? 415

                    : 400;

        return res.status(status).send({

            received: false
        });
    });

    return app;
}

module.exports = {

    webhookAllowed,

    createLalamoveWebhookApp
};

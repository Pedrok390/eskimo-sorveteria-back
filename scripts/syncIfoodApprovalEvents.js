"use strict";

require("dotenv").config({ quiet: true });

const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const {
    setTimeout: sleep
} = require("node:timers/promises");

const {
    URI,
    DATABASE,
    validateDispatchEnvironment
} = require(
    "../services/ifood/ifoodDispatchEnvironment"
);

const {
    createIfoodClient
} = require("../services/ifood/ifoodClient");

const {
    createEventSync,
    createEventJournal
} = require("../services/ifood/ifoodEventSync");

const MERCHANT =
    "75555c60-9ed3-466b-907f-d92962313af5";

const BASE =
    "https://merchant-api.ifood.com.br";

let stopped = false;

process.once("SIGINT", () => {
    stopped = true;
});

async function main() {

    assert.equal(
        process.env.IFOOD_EVENT_WORKER_ENABLED,
        "true",
        "Worker experimental desabilitado"
    );

    Object.assign(process.env, {
        NODE_ENV: "development",
        APPROVAL_DATABASE: DATABASE,
        MONGODB_URI: URI,
        IFOOD_ENV: "sandbox",
        IFOOD_DELIVERY_TEST_ENABLED: "false",
        UBER_DELIVERY_TEST_ENABLED: "false"
    });

    await mongoose.connect(URI, {
        serverSelectionTimeoutMS: 5000
    });

    try {

        validateDispatchEnvironment(
            mongoose.connection,
            process.env
        );

        const client = createIfoodClient();

        const merchant =
            await client.getMerchant(MERCHANT);

        assert.equal(merchant.id, MERCHANT);

        assert.equal(
            merchant.name,
            "Teste - ESKIMO COMERC-SHP-v2"
        );

        assert.equal(
            merchant.status,
            "DISABLED"
        );

        const journal =
            createEventJournal(
                mongoose.connection
            );

        async function request(
            endpoint,
            options
        ) {

            const token =
                await client.getAccessToken();

            return fetch(BASE + endpoint, {
                ...options,

                headers: {
                    Authorization:
                        "Bearer " + token,

                    Accept: "application/json",

                    ...options.headers
                },

                redirect: "error",

                signal:
                    AbortSignal.timeout(15000)
            });
        }

        const sync = createEventSync({

            merchantId: MERCHANT,

            async poll(merchantId) {

                const response = await request(

                    "/events/v1.0/events:polling?excludeHeartbeat=true",

                    {
                        method: "GET",

                        headers: {
                            "x-polling-merchants":
                                merchantId
                        }
                    }
                );

                if (response.status === 204) {
                    return [];
                }

                if (response.status !== 200) {
                    throw new Error(
                        "Polling HTTP " +
                        response.status
                    );
                }

                return response.json();
            },

            async acknowledge(events) {

                const response = await request(

                    "/events/v1.0/events/acknowledgment",

                    {
                        method: "POST",

                        headers: {
                            "Content-Type":
                                "application/json"
                        },

                        body:
                            JSON.stringify(events)
                    }
                );

                assert.equal(
                    response.status,
                    202,
                    "Confirmacao nao aceita"
                );
            },

            async isKnownOrder(
                merchantId,
                orderId
            ) {

                const attempt =
                    await mongoose.connection
                        .collection("ifooddispatchattempts")
                        .findOne({
                            merchantId,

                            providerOrderId: orderId,

                            provider: "ifood",

                            environment: "test",

                            status: "accepted"
                        });

                return Boolean(attempt);
            },

            persist: journal.persist
        });

        do {

            validateDispatchEnvironment(
                mongoose.connection,
                process.env
            );

            const result = await sync.syncOnce();

            console.log(
                "[SYNC]",
                result
            );

            if (
                !process.argv.includes("--watch") ||
                stopped
            ) {
                break;
            }

            // Sem requisicoes sobrepostas.

            await sleep(30000);

        } while (!stopped);

    } finally {

        await mongoose.disconnect();
    }
}

main().catch(error => {

    console.error(
        "[WORKER INTERROMPIDO]",
        error.code || error.name
    );

    process.exitCode = 1;
});

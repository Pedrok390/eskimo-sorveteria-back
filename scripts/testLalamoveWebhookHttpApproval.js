"use strict";

const assert = require("node:assert/strict");

const http = require("node:http");

const {

    createHmac

} = require("node:crypto");

const {

    WEBHOOK_PATH

} = require(
    "../services/lalamove/lalamoveWebhookPolicy"
);

const {

    COLLECTION

} = require(
    "../services/lalamove/lalamoveWebhookInbox"
);

const {

    createLalamoveWebhookApp

} = require(
    "../services/lalamove/lalamoveWebhookHttp"
);

const {

    createWebhookProcessor

} = require(
    "../services/lalamove/lalamoveWebhookProcessor"
);

function request({

    port,

    body,

    pathname = WEBHOOK_PATH,

    method = "POST",

    contentType = "application/json"

}) {

    return new Promise((resolve, reject) => {

        const raw =

            body == null

                ? ""

                : typeof body === "string"

                    ? body

                    : JSON.stringify(body);

        const req = http.request({

            hostname: "127.0.0.1",

            port,

            path: pathname,

            method,

            headers: {

                "Content-Type": contentType,

                "Content-Length":
                    Buffer.byteLength(raw)
            }

        }, response => {

            response.resume();

            response.once("end", () => {

                resolve(response.statusCode);
            });
        });

        req.setTimeout(10000, () => {

            req.destroy(
                new Error("Synthetic HTTP timeout")
            );
        });

        req.once("error", reject);

        req.end(raw);
    });
}

async function exerciseWebhookHttp({

    mongoose,

    Delivery,

    monitor,

    delivery,

    env: originalEnv,

    approve

}) {

    assert.equal(

        mongoose.connection.db.databaseName,

        "eskimo_approval_test"
    );

    assert.equal(

        mongoose.connection.host,

        "127.0.0.1"
    );

    const env = {

        ...originalEnv,

        LALAMOVE_WEBHOOK_ENABLED: "true",

        LALAMOVE_MONITOR_ENABLED: "true"
    };

    const collection =
        mongoose.connection.db.collection(
            COLLECTION
        );

    const filter = {

        provider: "lalamove",

        environment: "test",

        providerAccount:
            env.LALAMOVE_PROVIDER_ACCOUNT,

        order: delivery.order,

        store: delivery.store,

        delivery: delivery._id
    };

    assert.equal(

        await collection.countDocuments(filter),

        0
    );

    const payload = {

        apiKey: env.LALAMOVE_API_KEY,

        timestamp:
            Math.floor(Date.now() / 1000),

        eventId:
            "synthetic-webhook-approval",

        eventType:
            "ORDER_STATUS_CHANGED",

        eventVersion: "v3",

        data: {

            order: {

                orderId:
                    delivery.providerDeliveryId,

                market: "BR_RIO",

                status: "ON_GOING"
            },

            driver: {

                name: "Synthetic private driver",

                phone: "+5500000000000"
            },

            updatedAt:
                new Date().toISOString()
        }
    };

    function sign(value) {

        const canonical = [

            String(value.timestamp),

            "POST",

            WEBHOOK_PATH,

            "",

            JSON.stringify(value.data)

        ].join(
            String.fromCharCode(13, 10)
        );

        value.signature = createHmac(

            "sha256",

            env.LALAMOVE_API_SECRET

        )
            .update(canonical)
            .digest("hex");

        return value;
    }

    sign(payload);

    const app =
        createLalamoveWebhookApp({

            mongoose,

            Delivery,

            env
        });

    let server;

    try {

        server = await new Promise((resolve, reject) => {

            const listener = app.listen(

                0,

                "127.0.0.1",

                () => resolve(listener)
            );

            listener.once("error", reject);
        });

        const port =
            server.address().port;

        assert.equal(

            server.address().address,

            "127.0.0.1"
        );

        approve(
            "Receptor HTTP restrito ao loopback"
        );

        assert.equal(

            await request({ port }),

            200
        );

        assert.equal(

            await collection.countDocuments(filter),

            0
        );

        approve(
            "Handshake vazio nao cria registros"
        );

        const invalid =
            structuredClone(payload);

        invalid.signature = "0".repeat(64);

        assert.equal(

            await request({

                port,

                body: invalid
            }),

            401
        );

        approve(
            "HTTP rejeita assinatura invalida"
        );

        assert.equal(

            await request({

                port,

                body: "{invalid-json"
            }),

            400
        );

        approve(
            "HTTP rejeita JSON invalido"
        );

        assert.equal(

            await request({

                port,

                body: payload,

                contentType: "text/plain"
            }),

            415
        );

        assert.equal(

            await request({

                port,

                body: payload,

                pathname: "/different-webhook"
            }),

            404
        );

        approve(
            "Tipo de conteudo e caminho protegidos"
        );

        assert.equal(

            await request({

                port,

                body: {

                    oversized:
                        "x".repeat(110000)
                }
            }),

            413
        );

        approve(
            "Limite de tamanho HTTP aplicado"
        );

        const statuses =
            await Promise.all([

                request({

                    port,

                    body: payload
                }),

                request({

                    port,

                    body: payload
                }),

                request({

                    port,

                    body: payload
                })
            ]);

        assert.deepEqual(

            statuses,

            [200, 200, 200]
        );

        assert.equal(

            await collection.countDocuments(filter),

            1
        );

        approve(
            "Tres webhooks simultaneos criam um registro"
        );

        const record =
            await collection.findOne(filter);

        assert.equal(

            record.state,

            "pending"
        );

        const serialized =
            JSON.stringify(record);

        for (const value of [

            env.LALAMOVE_API_KEY,

            env.LALAMOVE_API_SECRET,

            payload.signature,

            "Synthetic private driver",

            "+5500000000000"

        ]) {

            assert.equal(

                serialized.includes(value),

                false
            );
        }

        approve(
            "Journal real nao armazena dados pessoais brutos"
        );

        const unknown =
            structuredClone(payload);

        unknown.data.order.orderId =
            "synthetic-unknown-order";

        sign(unknown);

        assert.equal(

            await request({

                port,

                body: unknown
            }),

            200
        );

        assert.equal(

            await collection.countDocuments(filter),

            1
        );

        approve(
            "Pedido externo desconhecido nao cria vinculo"
        );

        const failingProcessor =
            createWebhookProcessor({

                mongoose,

                Delivery,

                env,

                monitor: {

                    async tick() {

                        throw new Error(
                            "Synthetic provider timeout"
                        );
                    }
                }
            });

        await assert.rejects(

            failingProcessor.tick()
        );

        assert.equal(

            (await collection.findOne(filter))
                .state,

            "pending"
        );

        approve(
            "Falha de sincronizacao preserva evento pendente"
        );

        const processor =
            createWebhookProcessor({

                mongoose,

                Delivery,

                monitor,

                env
            });

        const result =
            await processor.tick();

        assert.equal(

            result.state,

            "synchronized"
        );

        assert.equal(

            result.eventsProcessed,

            1
        );

        const processed =
            await collection.findOne(filter);

        assert.equal(

            processed.state,

            "processed"
        );

        assert.equal(

            processed.attempts,

            1
        );

        approve(
            "Journal processado apos sincronizacao real do MongoDB"
        );

        assert.equal(

            await request({

                port,

                body: payload
            }),

            200
        );

        assert.equal(

            (await collection.findOne(filter))
                .state,

            "processed"
        );

        approve(
            "Reenvio nao reabre evento processado"
        );

        env.LALAMOVE_WEBHOOK_ENABLED = "false";

        assert.equal(

            await request({

                port,

                body: payload
            }),

            503
        );

        approve(
            "Desativacao do webhook bloqueia recebimento"
        );

        return result;

    } finally {

        if (server) {

            await new Promise(resolve => {

                server.close(resolve);
            });
        }

        assert.equal(

            mongoose.connection.db.databaseName,

            "eskimo_approval_test"
        );

        await collection.deleteMany(filter);

        assert.equal(

            await collection.countDocuments(filter),

            0
        );

        console.log(
            "[OK] Journal sintetico removido"
        );
    }
}

module.exports = {

    exerciseWebhookHttp
};

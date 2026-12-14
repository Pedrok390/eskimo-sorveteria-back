"use strict";

const test = require("node:test");

const assert = require("node:assert/strict");

const {

    createHmac

} = require("node:crypto");

const {

    WEBHOOK_PATH,

    verifyLalamoveWebhook

} = require(
    "../services/lalamove/lalamoveWebhookPolicy"
);

const {

    COLLECTION,

    createLalamoveWebhookInbox

} = require(
    "../services/lalamove/lalamoveWebhookInbox"
);

const NOW = 1800000000000;

function fixture() {

    const env = {

        NODE_ENV: "development",

        APPROVAL_DATABASE:
            "eskimo_approval_test",

        MONGODB_URI:
            "mongodb://127.0.0.1:27017/eskimo_approval_test",

        PAYMENTS_V2_ENABLED: "true",

        MP_TEST_STORE_ID:
            "111111111111111111111111",

        MP_TEST_BUYER_CLIENT_ID:
            "222222222222222222222222",

        LALAMOVE_APPROVAL_ORDER_ID:
            "333333333333333333333333",

        LALAMOVE_PROVIDER_ACCOUNT:
            "synthetic-lalamove",

        LALAMOVE_ENV: "sandbox",

        LALAMOVE_DELIVERY_ENABLED: "false",

        LALAMOVE_SANDBOX_DISPATCH_ENABLED: "true",

        LALAMOVE_CHECKOUT_PREVIEW_ENABLED: "false",

        LALAMOVE_WEBHOOK_ENABLED: "true",

        LALAMOVE_API_KEY:
            "pk_test_synthetic",

        LALAMOVE_API_SECRET:
            "sk_test_synthetic"
    };

    const payload = {

        apiKey: env.LALAMOVE_API_KEY,

        timestamp: NOW / 1000,

        eventId: "synthetic-event-1",

        eventType: "ORDER_STATUS_CHANGED",

        eventVersion: "v3",

        data: {

            order: {

                orderId: "3650237677443994376",

                market: "BR_RIO",

                status: "ON_GOING"
            },

            driver: {

                name: "Synthetic driver",

                phone: "+5500000000000"
            },

            updatedAt:
                new Date(NOW).toISOString()
        }
    };

    const f = {

        env,

        payload,

        delivery: {

            _id: "444444444444444444444444",

            store: env.MP_TEST_STORE_ID,

            order: env.LALAMOVE_APPROVAL_ORDER_ID
        },

        records: new Map(),

        writes: 0,

        reads: 0
    };

    f.sign = function sign(
        pathname = WEBHOOK_PATH
    ) {

        const raw =

            String(payload.timestamp) +

            "\r\nPOST\r\n" +

            pathname +

            "\r\n\r\n" +

            JSON.stringify(payload.data);

        payload.signature = createHmac(

            "sha256",

            env.LALAMOVE_API_SECRET

        )
            .update(raw)
            .digest("hex");
    };

    f.sign();

    f.verify = () => verifyLalamoveWebhook({

        payload,

        env,

        now: NOW
    });

    f.args = {

        env,

        now: () => NOW,

        mongoose: {

            connection: {

                readyState: 1,

                name: "eskimo_approval_test",

                host: "127.0.0.1",

                db: {

                    databaseName:
                        "eskimo_approval_test",

                    collection(name) {

                        assert.equal(name, COLLECTION);

                        return {

                            async updateOne(
                                filter,
                                update,
                                options
                            ) {

                                f.writes++;

                                assert.equal(

                                    options.writeConcern.w,

                                    "majority"
                                );

                                assert.equal(

                                    options.upsert,

                                    true
                                );

                                if (

                                    f.records.has(filter._id)

                                ) {

                                    return {

                                        acknowledged: true,

                                        upsertedCount: 0
                                    };
                                }

                                f.records.set(

                                    filter._id,

                                    update.$setOnInsert
                                );

                                return {

                                    acknowledged: true,

                                    upsertedCount: 1
                                };
                            }
                        };
                    }
                }
            }
        },

        Delivery: {

            findOne(filter) {

                f.reads++;

                assert.equal(

                    filter.store,

                    env.MP_TEST_STORE_ID
                );

                assert.equal(

                    filter.order,

                    env.LALAMOVE_APPROVAL_ORDER_ID
                );

                assert.equal(

                    filter.provider,

                    "lalamove"
                );

                assert.equal(

                    filter.environment,

                    "test"
                );

                assert.equal(

                    filter.providerAccount,

                    env.LALAMOVE_PROVIDER_ACCOUNT
                );

                return {

                    async lean() {

                        if (

                            filter.providerDeliveryId !==

                            "3650237677443994376"

                        ) {

                            return null;
                        }

                        return f.delivery;
                    }
                };
            }
        }
    };

    f.receive = () =>

        createLalamoveWebhookInbox(f.args)
            .receive(payload);

    return f;
}

test("Assinatura valida aceita evento", () => {

    const f = fixture();

    const result = f.verify();

    assert.equal(result.actionable, true);

    assert.equal(

        result.providerOrderId,

        "3650237677443994376"
    );

    assert.match(

        result.contentHash,

        /^[a-f0-9]{64}$/
    );
});

test("Alteracao de status invalida assinatura", () => {

    const f = fixture();

    f.payload.data.order.status =
        "COMPLETED";

    assert.throws(

        f.verify,

        {

            code: "LALAMOVE_WEBHOOK_AUTH_INVALID"
        }
    );
});

test("Identificador adulterado invalida assinatura", () => {

    const f = fixture();

    f.payload.data.order.orderId =
        "different-order";

    assert.throws(

        f.verify,

        {

            code: "LALAMOVE_WEBHOOK_AUTH_INVALID"
        }
    );
});

test("Chave divergente bloqueada", () => {

    const f = fixture();

    f.payload.apiKey =
        "pk_test_different";

    assert.throws(

        f.verify,

        {

            code: "LALAMOVE_WEBHOOK_AUTH_INVALID"
        }
    );
});

test("Caminho diferente invalida assinatura", () => {

    const f = fixture();

    f.sign("/different/webhook");

    assert.throws(

        f.verify,

        {

            code: "LALAMOVE_WEBHOOK_AUTH_INVALID"
        }
    );
});

test("Evento antigo demais bloqueado", () => {

    const f = fixture();

    f.payload.timestamp -=
        48 * 60 * 60;

    f.sign();

    assert.throws(

        f.verify,

        {

            code:
                "LALAMOVE_WEBHOOK_TIMESTAMP_INVALID"
        }
    );
});

test("Evento futuro bloqueado", () => {

    const f = fixture();

    f.payload.timestamp += 3600;

    f.sign();

    assert.throws(

        f.verify,

        {

            code:
                "LALAMOVE_WEBHOOK_TIMESTAMP_INVALID"
        }
    );
});

test("Evento com 23 horas ainda pode ser recebido", () => {

    const f = fixture();

    f.payload.timestamp -=
        23 * 60 * 60;

    f.sign();

    assert.equal(

        f.verify().actionable,

        true
    );
});

test("Mercado diferente do Rio bloqueado", () => {

    const f = fixture();

    f.payload.data.order.market =
        "HK_HKG";

    f.sign();

    assert.throws(

        f.verify,

        {

            code: "LALAMOVE_WEBHOOK_MARKET_INVALID"
        }
    );
});

test("Evento sem pedido nao provoca operacao", async () => {

    const f = fixture();

    f.payload.data = {

        balance: "100.00"
    };

    f.sign();

    const result = await f.receive();

    assert.equal(result.state, "ignored");

    assert.equal(f.reads, 0);

    assert.equal(f.writes, 0);
});

test("Evento desconhecido nao vincula nova entrega", async () => {

    const f = fixture();

    f.payload.data.order.orderId =
        "unknown-external-order";

    f.sign();

    const result = await f.receive();

    assert.equal(result.state, "ignored");

    assert.equal(f.writes, 0);
});

test("Evento valido persistido com majority", async () => {

    const f = fixture();

    const result = await f.receive();

    assert.equal(result.state, "persisted");

    assert.equal(f.records.size, 1);

    const record =
        [...f.records.values()][0];

    assert.equal(record.state, "pending");

    assert.equal(record.attempts, 0);

    assert.equal(

        record.providerOrderId,

        "3650237677443994376"
    );
});

test("Evento repetido nao cria novo registro", async () => {

    const f = fixture();

    assert.equal(

        (await f.receive()).state,

        "persisted"
    );

    assert.equal(

        (await f.receive()).state,

        "duplicate"
    );

    assert.equal(f.records.size, 1);
});

test("Metadados nao assinados nao evitam deduplicacao", async () => {

    const f = fixture();

    await f.receive();

    f.payload.eventId =
        "different-event-id";

    f.payload.eventType =
        "DIFFERENT_EVENT";

    const repeated = await f.receive();

    assert.equal(repeated.state, "duplicate");

    assert.equal(f.records.size, 1);
});

test("Nova assinatura do mesmo conteudo nao duplica registro", async () => {

    const f = fixture();

    await f.receive();

    f.payload.timestamp -= 10;

    f.sign();

    assert.equal(

        (await f.receive()).state,

        "duplicate"
    );

    assert.equal(f.records.size, 1);
});

test("Journal nao armazena dados pessoais ou credenciais", async () => {

    const f = fixture();

    await f.receive();

    const record =
        [...f.records.values()][0];

    const serialized =
        JSON.stringify(record);

    for (const value of [

        f.env.LALAMOVE_API_KEY,

        f.env.LALAMOVE_API_SECRET,

        f.payload.signature,

        "Synthetic driver",

        "+5500000000000"

    ]) {

        assert.equal(

            serialized.includes(value),

            false
        );
    }

    for (const field of [

        "payload",

        "data",

        "driver",

        "signature",

        "apiKey"

    ]) {

        assert.equal(

            Object.hasOwn(record, field),

            false
        );
    }
});

test("Assinatura invalida nao acessa entregas", async () => {

    const f = fixture();

    f.payload.signature =
        "0".repeat(64);

    await assert.rejects(

        f.receive(),

        {

            code: "LALAMOVE_WEBHOOK_AUTH_INVALID"
        }
    );

    assert.equal(f.reads, 0);

    assert.equal(f.writes, 0);
});

for (const alteration of [

    { NODE_ENV: "production" },

    { LALAMOVE_WEBHOOK_ENABLED: "false" },

    { LALAMOVE_DELIVERY_ENABLED: "true" },

    { LALAMOVE_ENV: "production" },

    { APPROVAL_DATABASE: "commercial" }

]) {

    test(

        "Ambiente bloqueado: " +
            Object.keys(alteration)[0],

        async () => {

            const f = fixture();

            Object.assign(f.env, alteration);

            await assert.rejects(

                f.receive(),

                {

                    code:
                        "LALAMOVE_WEBHOOK_ENVIRONMENT_BLOCKED"
                }
            );

            assert.equal(f.reads, 0);

            assert.equal(f.writes, 0);
        }
    );
}

test("Banco comercial nao recebe eventos", async () => {

    const f = fixture();

    f.args.mongoose.connection.name =
        "commercial";

    await assert.rejects(

        f.receive(),

        {

            code:
                "LALAMOVE_WEBHOOK_ENVIRONMENT_BLOCKED"
        }
    );

    assert.equal(f.writes, 0);
});

test("Webhook excessivamente grande bloqueado", () => {

    const f = fixture();

    f.payload.data.extra =
        "x".repeat(70000);

    f.sign();

    assert.throws(

        f.verify,

        {

            code:
                "LALAMOVE_WEBHOOK_PAYLOAD_TOO_LARGE"
        }
    );
});

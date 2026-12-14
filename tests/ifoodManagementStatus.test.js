"use strict";

const test = require("node:test");

const assert = require("node:assert/strict");

const mongoose = require("mongoose");

const {
    randomUUID
} = require("node:crypto");

const {
    DATABASE,
    URI
} = require(
    "../services/ifood/ifoodDispatchEnvironment"
);

const {
    readIfoodManagementStatus
} = require(
    "../services/ifood/ifoodManagementStatus"
);

const MERCHANT =
    "75555c60-9ed3-466b-907f-d92962313af5";

function fixture() {

    const storeId =
        new mongoose.Types.ObjectId();

    const orderId =
        new mongoose.Types.ObjectId();

    const providerOrderId =
        randomUUID();

    const env = {

        NODE_ENV: "development",

        APPROVAL_DATABASE: DATABASE,

        MONGODB_URI: URI,

        IFOOD_ENV: "sandbox",

        IFOOD_DELIVERY_TEST_ENABLED: "false"
    };

    let attempt = null;

    let events = [];

    const reads = [];

    const connection = {

        readyState: 1,

        name: DATABASE,

        host: "127.0.0.1",

        db: {

            collection(name) {

                assert.ok([

                    "ifooddispatchattempts",

                    "ifooddeliveryeventjournal"

                ].includes(name));

                return {

                    async findOne(filter) {

                        reads.push({
                            name,
                            filter
                        });

                        if (
                            name === "ifooddispatchattempts"
                        ) {

                            if (

                                String(filter._id) !==
                                    String(orderId) ||

                                String(filter.store) !==
                                    String(storeId) ||

                                filter.provider !== "ifood" ||

                                filter.environment !== "test"

                            ) {

                                return null;
                            }

                            return attempt;
                        }

                        return events.find(event =>

                            event.merchantId ===
                                filter.merchantId &&

                            event.orderId ===
                                filter.orderId

                        ) || null;
                    }
                };
            }
        },

        collection(name) {

            assert.equal(
                name,
                "ifooddeliveryeventjournal"
            );

            return {

                find(filter) {

                    const selected =
                        events.filter(event =>

                            event.merchantId ===
                                filter.merchantId &&

                            event.orderId ===
                                filter.orderId
                        );

                    return {

                        sort() {

                            return {

                                async toArray() {

                                    return selected;
                                }
                            };
                        }
                    };
                }
            };
        }
    };

    return {

        env,

        connection,

        storeId,

        orderId,

        providerOrderId,

        reads,

        setAttempt(values = {}) {

            attempt = {

                merchantId: MERCHANT,

                status: "accepted",

                providerOrderId,

                feeInCents: 1699,

                ...values
            };
        },

        setEvents(values) {

            events = values;
        },

        read(overrides = {}) {

            return readIfoodManagementStatus({

                connection,

                env,

                storeId,

                orderId,

                ...overrides
            });
        }
    };
}

test(
    "Pedido sem tentativa iFood",

    async () => {

        const f = fixture();

        const result = await f.read();

        assert.equal(
            result.status,
            "not_requested"
        );

        assert.equal(
            result.dispatchEnabled,
            false
        );

        assert.equal(
            result.cancellationEnabled,
            false
        );
    }
);

test(
    "Ambiente de producao bloqueado antes da consulta",

    async () => {

        const f = fixture();

        f.env.NODE_ENV = "production";

        await assert.rejects(

            f.read(),

            {
                code:
                    "IFOOD_DISPATCH_ENVIRONMENT_INVALID"
            }
        );

        assert.equal(
            f.reads.length,
            0
        );
    }
);

test(
    "Banco diferente da homologacao bloqueado",

    async () => {

        const f = fixture();

        f.connection.name = "eskimo";

        await assert.rejects(f.read());

        assert.equal(
            f.reads.length,
            0
        );
    }
);

test(
    "Contratacao comercial habilitada bloqueia consulta",

    async () => {

        const f = fixture();

        f.env.IFOOD_DELIVERY_TEST_ENABLED = "true";

        await assert.rejects(f.read());

        assert.equal(
            f.reads.length,
            0
        );
    }
);

test(
    "Identificador invalido rejeitado",

    async () => {

        const f = fixture();

        await assert.rejects(

            f.read({
                orderId: "invalid"
            }),

            {
                code:
                    "IFOOD_MANAGEMENT_IDENTIFIER_INVALID"
            }
        );

        assert.equal(
            f.reads.length,
            0
        );
    }
);

test(
    "Tentativa de outra unidade nao retornada",

    async () => {

        const f = fixture();

        f.setAttempt();

        const result = await f.read({

            storeId:
                new mongoose.Types.ObjectId()
        });

        assert.equal(
            result.status,
            "not_requested"
        );
    }
);

test(
    "Tentativa de outro pedido nao retornada",

    async () => {

        const f = fixture();

        f.setAttempt();

        const result = await f.read({

            orderId:
                new mongoose.Types.ObjectId()
        });

        assert.equal(
            result.status,
            "not_requested"
        );
    }
);

test(
    "Tentativa aceita sem eventos nao indica entrega concluida",

    async () => {

        const f = fixture();

        f.setAttempt();

        const result = await f.read();

        assert.equal(
            result.status,
            "accepted"
        );

        assert.equal(
            result.projection,
            null
        );

        assert.equal(
            result.feeInCents,
            1699
        );
    }
);

test(
    "Tentativa incerta exige revisao",

    async () => {

        const f = fixture();

        f.setAttempt({

            status: "needs_review",

            providerOrderId: null
        });

        const result = await f.read();

        assert.equal(
            result.reviewRequired,
            true
        );
    }
);

test(
    "Tentativa em andamento nao permite nova contratacao",

    async () => {

        const f = fixture();

        f.setAttempt({

            status: "dispatching",

            providerOrderId: null
        });

        const result = await f.read();

        assert.equal(
            result.status,
            "dispatching"
        );

        assert.equal(
            result.dispatchEnabled,
            false
        );
    }
);

test(
    "Identificador externo ausente exige revisao",

    async () => {

        const f = fixture();

        f.setAttempt({

            providerOrderId: null
        });

        const result = await f.read();

        assert.equal(
            result.reviewRequired,
            true
        );
    }
);

test(
    "Frete invalido rejeitado",

    async () => {

        const f = fixture();

        f.setAttempt({

            feeInCents: -1
        });

        await assert.rejects(

            f.read(),

            {
                code:
                    "IFOOD_MANAGEMENT_RECORD_INVALID"
            }
        );
    }
);

test(
    "Projecao recuperada do historico de eventos",

    async () => {

        const f = fixture();

        f.setAttempt();

        f.setEvents([

            {

                id: randomUUID(),

                merchantId: MERCHANT,

                orderId:
                    f.providerOrderId,

                code: "PLC",

                fullCode: "PLACED",

                createdAt:
                    "2026-12-14T12:00:00.000Z"
            },

            {

                id: randomUUID(),

                merchantId: MERCHANT,

                orderId:
                    f.providerOrderId,

                code: "CFM",

                fullCode: "CONFIRMED",

                createdAt:
                    "2026-12-14T12:01:00.000Z"
            }
        ]);

        const result =
            await f.read();

        assert.equal(

            result.projection.status,

            "confirmed"
        );
    }
);

test(
    "Metadados internos nao sao expostos",

    async () => {

        const f = fixture();

        f.setAttempt({

            payloadHash: "internal",

            accessToken: "secret",

            trackingUrl: "https://example.com"
        });

        const result =
            await f.read();

        for (const field of [

            "payloadHash",

            "accessToken",

            "trackingUrl",

            "merchantId"

        ]) {

            assert.equal(

                Object.hasOwn(
                    result,
                    field
                ),

                false
            );
        }
    }
);
"use strict";

const test = require("node:test");

const assert =
    require("node:assert/strict");

const {
    randomUUID
} = require("node:crypto");

const {
    TEST_ORIGIN,
    SIMULATION_DISTANCES,
    distanceKm,
    createSyntheticDestination,
    summarizeQuote
} = require(
    "../services/delivery/deliverySimulation"
);

const {
    createEventSync
} = require(
    "../services/ifood/ifoodEventSync"
);

const MERCHANT =
    "75555c60-9ed3-466b-907f-d92962313af5";

for (const kilometers of SIMULATION_DISTANCES) {

    test(
        "Distancia sintetica: " + kilometers + " km",

        () => {

            const destination =
                createSyntheticDestination(
                    kilometers
                );

            const measured = distanceKm(
                TEST_ORIGIN,
                destination
            );

            assert.ok(
                Math.abs(measured - kilometers) <
                    0.0001
            );
        }
    );
}

for (const value of [
    -1,
    0,
    10.1,
    NaN,
    Infinity,
    "2"
]) {

    test("Distancia invalida rejeitada", () => {

        assert.throws(
            () => createSyntheticDestination(value)
        );
    });
}

test("Valores monetarios preservados", () => {

    const result = summarizeQuote({
        currency: "BRL",
        feeInCents: 1299,
        distanceMeters: 1174,
        durationMinutes: 35
    });

    assert.equal(result.feeInCents, 1299);
    assert.equal(result.distanceMeters, 1174);
});

function fixture() {

    const orderId = randomUUID();

    const first = {
        id: randomUUID(),
        merchantId: MERCHANT,
        orderId,
        code: "PLC",
        fullCode: "PLACED",
        createdAt: "2026-12-14T12:00:00.000Z"
    };

    const second = {
        ...first,
        id: randomUUID(),
        code: "CFM",
        fullCode: "CONFIRMED",
        createdAt: "2026-12-14T12:01:00.000Z"
    };

    const persisted = new Map();
    const acknowledged = [];

    const args = {

        merchantId: MERCHANT,

        async poll() {

            return [
                second,
                first,
                first
            ];
        },

        async isKnownOrder(merchant, order) {

            return merchant === MERCHANT &&
                order === orderId;
        },

        async persist(event) {

            persisted.set(event.id, event);
        },

        async acknowledge(events) {

            for (const event of events) {

                assert.ok(
                    persisted.has(event.id)
                );
            }

            acknowledged.push(...events);
        }
    };

    return {
        args,
        first,
        second,
        persisted,
        acknowledged
    };
}

test(
    "Eventos armazenados antes da confirmacao",

    async () => {

        const f = fixture();

        const sync =
            createEventSync(f.args);

        const result =
            await sync.syncOnce();

        assert.equal(result.received, 3);
        assert.equal(result.persisted, 2);
        assert.equal(result.acknowledged, 2);

        assert.equal(
            [...f.persisted.keys()][0],
            f.first.id
        );
    }
);

test(
    "Eventos repetidos nao duplicam historico",

    async () => {

        const f = fixture();

        const sync =
            createEventSync(f.args);

        await sync.syncOnce();
        await sync.syncOnce();

        assert.equal(f.persisted.size, 2);
    }
);

test(
    "Falha de persistencia impede ACK",

    async () => {

        const f = fixture();

        f.args.persist = async () => {

            throw new Error(
                "MongoDB indisponivel"
            );
        };

        await assert.rejects(
            createEventSync(f.args).syncOnce()
        );

        assert.equal(
            f.acknowledged.length,
            0
        );
    }
);

test(
    "Evento de merchant diferente bloqueado",

    async () => {

        const f = fixture();

        f.first.merchantId = randomUUID();

        await assert.rejects(
            createEventSync(f.args).syncOnce(),
            {
                code: "IFOOD_EVENT_INVALID"
            }
        );

        assert.equal(f.persisted.size, 0);
    }
);

test(
    "Pedido desconhecido nao recebe ACK",

    async () => {

        const f = fixture();

        f.first.orderId = randomUUID();

        await assert.rejects(
            createEventSync(f.args).syncOnce(),
            {
                code: "IFOOD_UNKNOWN_TEST_ORDER"
            }
        );

        assert.equal(f.acknowledged.length, 0);
    }
);

test(
    "Identificador duplicado com dados divergentes",

    async () => {

        const f = fixture();

        f.args.poll = async () => [
            f.first,
            {
                ...f.first,
                code: "CAN",
                fullCode: "CANCELLED"
            }
        ];

        await assert.rejects(
            createEventSync(f.args).syncOnce(),
            {
                code: "IFOOD_EVENT_ID_CONFLICT"
            }
        );
    }
);

test(
    "Resposta vazia nao envia confirmacao",

    async () => {

        const f = fixture();

        f.args.poll = async () => [];

        const result =
            await createEventSync(
                f.args
            ).syncOnce();

        assert.equal(result.received, 0);
        assert.equal(f.acknowledged.length, 0);
    }
);

test(
    "Sincronizacoes simultaneas bloqueadas",

    async () => {

        const f = fixture();

        let release;

        f.args.poll = () => new Promise(
            resolve => {
                release = resolve;
            }
        );

        const sync =
            createEventSync(f.args);

        const first = sync.syncOnce();

        await assert.rejects(
            sync.syncOnce(),
            {
                code: "IFOOD_SYNC_ALREADY_RUNNING"
            }
        );

        release([]);

        await first;
    }
);

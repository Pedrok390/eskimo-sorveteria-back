"use strict";

const test = require("node:test");

const assert = require("node:assert/strict");

const {

    nextDelay,

    createReadOnlyFetch,

    createLalamoveMonitor

} = require(
    "../services/lalamove/lalamoveMonitor"
);

function fixture() {

    let reads = 0;

    let syncs = 0;

    const env = {

        NODE_ENV: "development",

        APPROVAL_DATABASE:
            "eskimo_approval_test",

        MONGODB_URI:
            "mongodb://127.0.0.1:27017/eskimo_approval_test",

        MP_TEST_STORE_ID:
            "111111111111111111111111",

        MP_TEST_BUYER_CLIENT_ID:
            "222222222222222222222222",

        LALAMOVE_APPROVAL_ORDER_ID:
            "333333333333333333333333",

        LALAMOVE_PROVIDER_ACCOUNT:
            "synthetic-lalamove",

        PAYMENTS_V2_ENABLED: "true",

        LALAMOVE_ENV: "sandbox",

        LALAMOVE_DELIVERY_ENABLED: "false",

        LALAMOVE_SANDBOX_DISPATCH_ENABLED: "true",

        LALAMOVE_CHECKOUT_PREVIEW_ENABLED: "false",

        LALAMOVE_MONITOR_ENABLED: "true",

        LALAMOVE_API_KEY:
            "pk_test_synthetic",

        LALAMOVE_API_SECRET:
            "sk_test_synthetic"
    };

    const f = {

        env,

        delivery: {

            status: "registered",

            providerStatus:
                "ASSIGNING_DRIVER",

            providerDeliveryId:
                "3650237677443994376"
        },

        reads: () => reads,

        syncs: () => syncs
    };

    f.args = {

        env,

        mongoose: {

            connection: {

                readyState: 1,

                name: "eskimo_approval_test",

                host: "127.0.0.1",

                db: {

                    databaseName:
                        "eskimo_approval_test"
                }
            }
        },

        Delivery: {

            findOne(filter) {

                reads++;

                assert.deepEqual(

                    filter,

                    {

                        order:
                            env.LALAMOVE_APPROVAL_ORDER_ID,

                        store:
                            env.MP_TEST_STORE_ID,

                        provider: "lalamove",

                        environment: "test",

                        providerAccount:
                            env.LALAMOVE_PROVIDER_ACCOUNT
                    }
                );

                return {

                    async lean() {

                        return f.delivery;
                    }
                };
            }
        },

        syncService: {

            async sync(identity) {

                syncs++;

                assert.deepEqual(

                    identity,

                    {

                        orderId:
                            env.LALAMOVE_APPROVAL_ORDER_ID,

                        storeId:
                            env.MP_TEST_STORE_ID
                    }
                );

                return {

                    status: "registered",

                    providerStatus: "ON_GOING"
                };
            }
        }
    };

    return f;
}

test("Monitor sincroniza pedido autorizado", async () => {

    const f = fixture();

    const monitor =
        createLalamoveMonitor(f.args);

    const result = await monitor.tick();

    assert.equal(result.state, "synchronized");

    assert.equal(result.providerStatus, "ON_GOING");

    assert.equal(f.reads(), 1);

    assert.equal(f.syncs(), 1);
});

test("Ausencia de entrega nao consulta prestador", async () => {

    const f = fixture();

    f.delivery = null;

    const result =
        await createLalamoveMonitor(f.args).tick();

    assert.equal(result.state, "idle");

    assert.equal(f.syncs(), 0);
});

for (const status of [

    "COMPLETED",

    "CANCELED",

    "REJECTED",

    "EXPIRED"

]) {

    test("Estado terminal: " + status, async () => {

        const f = fixture();

        f.delivery.providerStatus = status;

        const result =
            await createLalamoveMonitor(f.args).tick();

        assert.equal(result.state, "terminal");

        assert.equal(f.syncs(), 0);
    });
}

test("Entrega sem identificador permanece bloqueada", async () => {

    const f = fixture();

    f.delivery.providerDeliveryId = null;

    const result =
        await createLalamoveMonitor(f.args).tick();

    assert.equal(result.state, "awaiting_review");

    assert.equal(f.syncs(), 0);
});

test("Contratacao em processamento nao e sincronizada", async () => {

    const f = fixture();

    f.delivery.status = "dispatching";

    const result =
        await createLalamoveMonitor(f.args).tick();

    assert.equal(result.state, "awaiting_review");

    assert.equal(f.syncs(), 0);
});

test("Cancelamento incerto com ID pode ser consultado", async () => {

    const f = fixture();

    f.delivery.status = "needs_review";

    f.delivery.reviewReason =
        "lalamove_cancellation_pending";

    const result =
        await createLalamoveMonitor(f.args).tick();

    assert.equal(result.state, "synchronized");

    assert.equal(f.syncs(), 1);
});

for (const alteration of [

    { NODE_ENV: "production" },

    { LALAMOVE_MONITOR_ENABLED: "false" },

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

                createLalamoveMonitor(f.args).tick(),

                {

                    code:
                        "LALAMOVE_MONITOR_ENVIRONMENT_BLOCKED"
                }
            );

            assert.equal(f.reads(), 0);

            assert.equal(f.syncs(), 0);
        }
    );
}

test("Ciclos simultaneos nao se sobrepoem", async () => {

    const f = fixture();

    let release;

    const pending = new Promise(resolve => {

        release = resolve;
    });

    let calls = 0;

    f.args.syncService.sync = async () => {

        calls++;

        await pending;

        return {

            status: "registered",

            providerStatus: "ON_GOING"
        };
    };

    const monitor =
        createLalamoveMonitor(f.args);

    const first = monitor.tick();

    try {

        const second = await monitor.tick();

        assert.equal(second.state, "busy");

    } finally {

        release();
    }

    await first;

    assert.equal(calls, 1);
});

test("Falha nao deixa monitor permanentemente bloqueado", async () => {

    const f = fixture();

    let calls = 0;

    f.args.syncService.sync = async () => {

        calls++;

        if (calls === 1) {

            throw new Error("Synthetic timeout");
        }

        return {

            status: "registered",

            providerStatus: "ON_GOING"
        };
    };

    const monitor =
        createLalamoveMonitor(f.args);

    await assert.rejects(monitor.tick());

    const recovered = await monitor.tick();

    assert.equal(recovered.state, "synchronized");

    assert.equal(calls, 2);
});

test("Intervalo aumenta progressivamente apos falhas", () => {

    assert.deepEqual(

        [0, 1, 2, 3, 4, 20].map(nextDelay),

        [

            30000,

            60000,

            120000,

            240000,

            300000,

            300000
        ]
    );
});

const BASE =
    "https://rest.sandbox.lalamove.com";

test("Transporte permite GET Sandbox sem redirecionamento", async () => {

    let calls = 0;

    const fetch = createReadOnlyFetch(

        async (url, options) => {

            calls++;

            assert.equal(options.method, "GET");

            assert.equal(options.redirect, "error");

            return { status: 200 };
        }
    );

    await fetch(BASE + "/v3/orders/123", {

        method: "GET"
    });

    assert.equal(calls, 1);
});

for (const [url, method] of [

    [BASE + "/v3/orders", "POST"],

    [BASE + "/v3/orders/123", "DELETE"],

    [BASE + "/v3/quotations", "POST"],

    ["https://rest.lalamove.com/v3/orders/123", "GET"],

    [BASE + "/v3/orders/123?extra=true", "GET"]

]) {

    test(

        "Transporte bloqueia " + method + " " + url,

        async () => {

            let calls = 0;

            const fetch = createReadOnlyFetch(

                async () => {

                    calls++;
                }
            );

            await assert.rejects(

                fetch(url, { method }),

                {

                    code:
                        "LALAMOVE_MONITOR_OPERATION_BLOCKED"
                }
            );

            assert.equal(calls, 0);
        }
    );
}

"use strict";

const test = require("node:test");

const assert = require("node:assert/strict");

const { createHmac } =
    require("node:crypto");

const {

    normalizeCourier,

    createLalamoveCourierTransport

} = require(
    "../services/lalamove/lalamoveCourier"
);

const {

    createReadOnlyFetch

} = require(
    "../services/lalamove/lalamoveMonitor"
);

const {

    serializeLalamoveDelivery

} = require(
    "../services/lalamove/lalamoveManagementPolicy"
);

const NOW = 1800000000123;

const BASE =
    "https://rest.sandbox.lalamove.com";

const identity = {

    providerOrderId: "1001",

    quoteId: "2001"
};

function fixture() {

    const env = {

        NODE_ENV: "development",

        LALAMOVE_ENV: "sandbox",

        LALAMOVE_DELIVERY_ENABLED: "false",

        LALAMOVE_SANDBOX_DISPATCH_ENABLED: "true",

        LALAMOVE_API_KEY:
            "pk_test_synthetic",

        LALAMOVE_API_SECRET:
            "sk_test_synthetic"
    };

    const f = {

        env,

        calls: [],

        status: "ON_GOING",

        driverId: "3001",

        driverStatus: 200,

        driver: {

            driverId: "3001",

            name: "Synthetic driver",

            plateNumber: "**ABC1*",

            phone: "PRIVATE_PHONE",

            coordinates: {

                lat: "10",

                lng: "20"
            },

            photo: "PRIVATE_PHOTO"
        }
    };

    f.transport =
        createLalamoveCourierTransport({

            env,

            now: () => NOW,

            fetchImpl: createReadOnlyFetch(

                async (url, options) => {

                    f.calls.push({

                        url,

                        method: options.method
                    });

                    assert.equal(

                        options.method,

                        "GET"
                    );

                    if (url.includes("/drivers/")) {

                        const endpoint =
                            new URL(url).pathname;

                        const canonical = [

                            String(NOW),

                            "GET",

                            endpoint,

                            "",

                            ""

                        ].join(
                            String.fromCharCode(13, 10)
                        );

                        const signature =
                            createHmac(

                                "sha256",

                                env.LALAMOVE_API_SECRET

                            )
                                .update(canonical)
                                .digest("hex");

                        assert.equal(

                            options.headers.Authorization,

                            "hmac " +

                                env.LALAMOVE_API_KEY +

                                ":" +

                                NOW +

                                ":" +

                                signature
                        );

                        return {

                            status: f.driverStatus,

                            async json() {

                                return {

                                    data: f.driver
                                };
                            }
                        };
                    }

                    return {

                        status: 200,

                        async json() {

                            return {

                                data: {

                                    orderId:
                                        identity.providerOrderId,

                                    quotationId:
                                        identity.quoteId,

                                    status: f.status,

                                    driverId: f.driverId,

                                    priceBreakdown: {

                                        total: "8.38",

                                        currency: "BRL"
                                    }
                                }
                            };
                        }
                    };
                }
            )
        });

    return f;
}

test("Nome e placa mascarada normalizados", () => {

    const f = fixture();

    assert.deepEqual(

        normalizeCourier(f.driver, "3001", NOW),

        {

            name: "Synthetic driver",

            vehicleLicensePlate: "**ABC1*",

            observedAt: new Date(NOW)
        }
    );
});

test("Identificador divergente rejeitado", () => {

    const f = fixture();

    assert.equal(

        normalizeCourier(f.driver, "different", NOW),

        null
    );
});

test("Dados pessoais desnecessarios nao sao retornados", () => {

    const f = fixture();

    const courier =
        normalizeCourier(f.driver, "3001", NOW);

    const serialized =
        JSON.stringify(courier);

    assert.equal(

        serialized.includes("PRIVATE_PHONE"),

        false
    );

    assert.equal(

        serialized.includes("PRIVATE_PHOTO"),

        false
    );

    assert.equal(

        Object.hasOwn(courier, "coordinates"),

        false
    );

    assert.equal(

        Object.hasOwn(courier, "driverId"),

        false
    );
});

test("Entregador encontrado consulta nome e placa", async () => {

    const f = fixture();

    const result =
        await f.transport.getOrder(identity);

    assert.equal(

        result.courier.name,

        "Synthetic driver"
    );

    assert.equal(

        result.courier.vehicleLicensePlate,

        "**ABC1*"
    );

    assert.deepEqual(

        f.calls.map(item => item.url),

        [

            BASE + "/v3/orders/1001",

            BASE + "/v3/orders/1001/drivers/3001"
        ]
    );
});

test("Motorista durante entrega pode ser consultado", async () => {

    const f = fixture();

    f.status = "PICKED_UP";

    const result =
        await f.transport.getOrder(identity);

    assert.ok(result.courier);

    assert.equal(f.calls.length, 2);
});

for (const status of [

    "ASSIGNING_DRIVER",

    "COMPLETED",

    "CANCELED",

    "REJECTED",

    "EXPIRED"

]) {

    test("Nao consulta motorista em " + status, async () => {

        const f = fixture();

        f.status = status;

        const result =
            await f.transport.getOrder(identity);

        assert.equal(result.courier, null);

        assert.equal(f.calls.length, 1);
    });
}

test("Motorista ainda indisponivel nao gera consulta", async () => {

    const f = fixture();

    f.driverId = "";

    const result =
        await f.transport.getOrder(identity);

    assert.equal(result.courier, null);

    assert.equal(f.calls.length, 1);
});

test("HTTP 403 nao interrompe sincronizacao", async () => {

    const f = fixture();

    f.driverStatus = 403;

    const result =
        await f.transport.getOrder(identity);

    assert.equal(result.courier, null);

    assert.equal(

        result.providerStatus,

        "ON_GOING"
    );
});

test("Motorista substituido retorna os novos dados", async () => {

    const f = fixture();

    const first =
        await f.transport.getOrder(identity);

    f.driverId = "3002";

    f.driver = {

        driverId: "3002",

        name: "New synthetic driver",

        plateNumber: "**XYZ2*"
    };

    const second =
        await f.transport.getOrder(identity);

    assert.notEqual(

        first.courier.name,

        second.courier.name
    );

    assert.equal(

        second.courier.vehicleLicensePlate,

        "**XYZ2*"
    );
});

test("Desistencia remove identificacao ativa", async () => {

    const f = fixture();

    const first =
        await f.transport.getOrder(identity);

    assert.ok(first.courier);

    f.status = "ASSIGNING_DRIVER";

    const second =
        await f.transport.getOrder(identity);

    assert.equal(second.courier, null);
});

test("Ambiente comercial bloqueado", async () => {

    const f = fixture();

    f.env.NODE_ENV = "production";

    await assert.rejects(

        f.transport.getOrder(identity)
    );

    assert.equal(f.calls.length, 0);
});

test("Worker nao permite DELETE de motorista", async () => {

    let calls = 0;

    const fetch = createReadOnlyFetch(async () => {

        calls++;
    });

    await assert.rejects(

        fetch(

            BASE + "/v3/orders/1001/drivers/3001",

            { method: "DELETE" }
        )
    );

    assert.equal(calls, 0);
});

test("Management nao expoe dados particulares", () => {

    const f = fixture();

    const result =
        serializeLalamoveDelivery({

            status: "registered",

            providerStatus: "ON_GOING",

            courier: f.driver
        });

    assert.equal(

        result.courier.name,

        "Synthetic driver"
    );

    assert.equal(

        Object.hasOwn(result.courier, "phone"),

        false
    );

    assert.equal(

        Object.hasOwn(result.courier, "driverId"),

        false
    );
});

test("Entrega terminal nao expoe motorista antigo", () => {

    const f = fixture();

    const result =
        serializeLalamoveDelivery({

            status: "registered",

            providerStatus: "COMPLETED",

            courier: f.driver
        });

    assert.equal(result.courier, null);
});

test("Placa com conteudo invalido nao e utilizada", () => {

    const f = fixture();

    f.driver.plateNumber = "<script>";

    const courier =
        normalizeCourier(f.driver, "3001");

    assert.equal(

        courier.vehicleLicensePlate,

        null
    );
});

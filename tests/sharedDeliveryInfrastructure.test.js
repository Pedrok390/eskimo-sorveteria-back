"use strict";

const test = require("node:test");

const assert = require("node:assert/strict");

const {

    findExistingDelivery,

    reserveSharedDelivery

} = require(
    "../services/delivery/sharedDeliveryClaim"
);

const {

    normalizeGeocodingResult,

    resolveDeliveryCoordinates

} = require(
    "../services/delivery/deliveryGeocoding"
);

const identity = {

    order: "111111111111111111111111",

    store: "222222222222222222222222",

    provider: "uber_direct",

    providerAccount: "fixture-account",

    environment: "test"
};

function deliveryModel(record) {

    return {

        findOne(filter) {

            assert.deepEqual(filter, {

                order: identity.order
            });

            return {

                then(resolve) {

                    return Promise.resolve(record)
                        .then(resolve);
                },

                session() {

                    return Promise.resolve(record);
                }
            };
        }
    };
}

test("Pedido sem entrega permanece disponivel", async () => {

    assert.equal(

        await findExistingDelivery({

            Delivery: deliveryModel(null),

            filter: identity

        }),

        null
    );
});

test("Entrega existente do mesmo prestador e reutilizada", async () => {

    const existing = {

        ...identity,

        status: "registered"
    };

    const result = await findExistingDelivery({

        Delivery: deliveryModel(existing),

        filter: identity
    });

    assert.equal(result, existing);
});

for (const provider of ["uber_direct", "ifood"]) {

    test("Prestador diferente bloqueado: " + provider, async () => {

        const other = provider === "ifood"

            ? "uber_direct"

            : "ifood";

        await assert.rejects(

            findExistingDelivery({

                Delivery: deliveryModel({

                    ...identity,

                    provider: other
                }),

                filter: {

                    ...identity,

                    provider
                }
            }),

            {

                code: "DELIVERY_PROVIDER_CONFLICT"
            }
        );
    });
}

test("Entrega de outra unidade nao pode ser reutilizada", async () => {

    await assert.rejects(

        findExistingDelivery({

            Delivery: deliveryModel({

                ...identity,

                store: "333333333333333333333333"
            }),

            filter: identity
        }),

        {

            code: "DELIVERY_PROVIDER_CONFLICT"
        }
    );
});

test("Ambiente comercial bloqueado na reserva compartilhada", async () => {

    await assert.rejects(

        findExistingDelivery({

            Delivery: deliveryModel(null),

            filter: {

                ...identity,

                environment: "production"
            }
        }),

        {

            code: "DELIVERY_IDENTITY_INVALID"
        }
    );
});

function reservationFixture(provider) {

    const filter = {

        ...identity,

        provider
    };

    let created = 0;
    let claims = 0;
    let ended = 0;

    const session = {

        async withTransaction(callback) {

            await callback();
        },

        async endSession() {

            ended++;
        }
    };

    const Delivery = {

        ...deliveryModel(null),

        async createIndexes() {},

        async create(documents, options) {

            assert.equal(
                options.session,
                session
            );

            created++;

            assert.equal(
                documents[0].provider,
                provider
            );

            assert.equal(
                documents[0].status,
                "dispatching"
            );

            return documents;
        }
    };

    const Order = {

        async findOneAndUpdate(filter, update, options) {

            claims++;

            assert.equal(
                options.session,
                session
            );

            assert.equal(
                update.$inc.paymentRevision,
                1
            );

            assert.equal(

                update.$set["delivery.status"],

                "dispatching"
            );

            // Nenhuma alteracao do total pago.

            assert.equal(

                Object.hasOwn(update.$set, "total"),

                false
            );

            return { _id: identity.order };
        }
    };

    return {

        args: {

            mongoose: {

                async startSession() {

                    return session;
                }
            },

            Order,

            Delivery,

            filter,

            claimFilter: {

                _id: identity.order,

                store: identity.store,

                channel: "online",

                paymentSchemaVersion: 2,

                paymentEnvironment: "test",

                paymentStatus: "paid",

                paymentRevision: 0,

                status: "preparing",

                "stockReservation.status": "consumed",

                "delivery.provider": provider,

                "delivery.status": "quoted",

                "delivery.deliveryId": null
            },

            quote: {

                quoteId: "quote-fixture",

                currency: "BRL",

                feeInCents: 1299
            },

            quoteExpiresAt:
                new Date(Date.now() + 3600000),

            packageSize: "small",

            externalReference: "fixture-reference",

            idempotencyKey: "fixture-key"
        },

        counts() {

            return { created, claims, ended };
        }
    };
}

for (const provider of ["uber_direct", "ifood"]) {

    test("Reserva transacional compartilhada: " + provider, async () => {

        const fixture = reservationFixture(provider);

        const result = await reserveSharedDelivery(

            fixture.args
        );

        assert.equal(result.alreadyExists, false);

        assert.equal(

            result.delivery.provider,

            provider
        );

        assert.deepEqual(

            fixture.counts(),

            {

                created: 1,

                claims: 1,

                ended: 1
            }
        );
    });
}

test("Pedido sem pagamento nao pode reservar entrega", async () => {

    const fixture = reservationFixture("ifood");

    fixture.args.claimFilter.paymentStatus = "unpaid";

    await assert.rejects(

        reserveSharedDelivery(fixture.args),

        {

            code: "DELIVERY_ORDER_NOT_READY"
        }
    );

    assert.equal(
        fixture.counts().created,
        0
    );
});

test("Pedido com cotacao expirada nao reserva entrega", async () => {

    const fixture = reservationFixture("ifood");

    fixture.args.quoteExpiresAt =
        new Date(Date.now() - 1000);

    await assert.rejects(

        reserveSharedDelivery(fixture.args),

        {

            code: "DELIVERY_QUOTE_EXPIRED"
        }
    );

    assert.equal(
        fixture.counts().created,
        0
    );
});

// =====================================
// GEOCODIFICACAO
// =====================================

const address = {

    street: "Rua Experimental",

    number: "100",

    city: "Rio de Janeiro",

    state: "RJ",

    zipCode: "23000-000"
};

const geoResult = {

    country_code: "br",

    state_code: "RJ",

    result_type: "building",

    street: "Rua Experimental",

    housenumber: "100",

    city: "Rio de Janeiro",

    postcode: "23000000",

    lat: -22.90,

    lon: -43.50,

    rank: {

        confidence: 0.95
    }
};

test("Endereco exato retorna coordenadas verificadas", () => {

    const result = normalizeGeocodingResult({

        results: [geoResult]

    }, address);

    assert.equal(result.latitude, -22.90);

    assert.equal(result.longitude, -43.50);

    assert.equal(result.source, "geoapify");
});

for (const invalid of [

    { housenumber: "200" },

    { street: "Outra rua" },

    { country_code: "us" },

    { state_code: "SP" },

    { city: "Outra cidade" },

    { postcode: "11111111" },

    { result_type: "street" },

    { result_type: "postcode" },

    { rank: { confidence: 0.5 } },

    { lat: null },

    { lon: 200 },

    { lat: 0, lon: 0 }

]) {

    test("Localizacao imprecisa bloqueada", () => {

        assert.throws(

            () => normalizeGeocodingResult({

                results: [

                    {

                        ...geoResult,

                        ...invalid
                    }
                ]

            }, address),

            {

                code: "DELIVERY_ADDRESS_NOT_PRECISE"
            }
        );
    });
}

test("Enderecos ambiguos nao recebem coordenadas arbitrarias", () => {

    assert.throws(

        () => normalizeGeocodingResult({

            results: [

                geoResult,

                {

                    ...geoResult,

                    lat: -22.91
                }
            ]

        }, address),

        {

            code: "DELIVERY_ADDRESS_AMBIGUOUS"
        }
    );
});

test("Geocodificacao ignora coordenadas enviadas pelo navegador", async () => {

    const result = await resolveDeliveryCoordinates({

        address: {

            ...address,

            latitude: 10,

            longitude: 20
        },

        env: {

            GEOAPIFY_API_KEY: "simulated-key"
        },

        fetchImpl: async (url, options) => {

            const request = new URL(url);

            assert.equal(

                request.hostname,

                "api.geoapify.com"
            );

            assert.equal(

                request.pathname,

                "/v1/geocode/search"
            );

            assert.equal(

                request.searchParams.get("housenumber"),

                "100"
            );

            assert.equal(

                request.searchParams.has("latitude"),

                false
            );

            assert.equal(
                options.redirect,
                "error"
            );

            return {

                ok: true,

                async json() {

                    return {

                        results: [geoResult]
                    };
                }
            };
        }
    });

    assert.equal(result.latitude, -22.90);

    assert.equal(result.longitude, -43.50);
});

test("Falha do geocodificador nao expoe chave ou endereco", async () => {

    await assert.rejects(

        resolveDeliveryCoordinates({

            address,

            env: {

                GEOAPIFY_API_KEY: "private-fixture-key"
            },

            fetchImpl: async () => {

                throw new Error(
                    "private-fixture-key"
                );
            }
        }),

        error =>

            error.code ===
                "GEOCODING_PROVIDER_UNAVAILABLE" &&

            !error.message.includes(
                "private-fixture-key"
            )
    );
});

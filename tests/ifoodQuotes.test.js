"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {

    TEST_MERCHANTS,

    validateIfoodEnvironment,

    validateMerchantId,

    validateCoordinates,

    normalizeIfoodQuote,

    toCents

} = require("../services/ifood/ifoodPolicy");

const {

    createIfoodClient

} = require("../services/ifood/ifoodClient");

const merchantId = TEST_MERCHANTS[0];

const env = {

    IFOOD_ENV: "sandbox",

    IFOOD_DELIVERY_TEST_ENABLED: "false",

    IFOOD_CLIENT_ID: "fixture-id",

    IFOOD_CLIENT_SECRET: "fixture-secret"
};

const now = Date.now();

const quote = {

    id:
        "b8de287f-c162-4c7f-8a6c-230c94b2afa7",

    expirationAt:
        new Date(now + 86400000).toISOString(),

    distance: 1174,

    preparationTime: 0,

    quote: {

        grossValue: 12.99,

        discount: 0,

        raise: 0,

        netValue: 12.99
    },

    deliveryTime: {

        min: 1496,

        max: 2096
    }
};

function response(data, status = 200) {

    return {

        ok: status >= 200 && status < 300,

        status,

        async json() {

            return data;
        }
    };
}

test("Ambiente sandbox autorizado", () => {

    assert.equal(

        validateIfoodEnvironment(env).clientId,

        "fixture-id"
    );
});

for (const override of [

    { IFOOD_ENV: "production" },

    { IFOOD_ENV: undefined },

    { IFOOD_DELIVERY_TEST_ENABLED: "true" },

    { IFOOD_CLIENT_ID: "" },

    { IFOOD_CLIENT_SECRET: "" }

]) {

    test("Ambiente invalido bloqueado", () => {

        assert.throws(

            () => validateIfoodEnvironment({

                ...env,

                ...override
            }),

            error =>
                error.statusCode === 503
        );
    });
}

test("Merchant de teste autorizado", () => {

    assert.equal(

        validateMerchantId(merchantId),

        merchantId
    );
});

test("Merchant externo bloqueado", () => {

    assert.throws(

        () => validateMerchantId(
            "11111111-1111-4111-8111-111111111111"
        ),

        error =>
            error.statusCode === 403
    );
});

test("Coordenadas validas aceitas", () => {

    assert.deepEqual(

        validateCoordinates(-9.81, -67.94),

        {

            latitude: -9.81,

            longitude: -67.94
        }
    );
});

for (const coordinates of [

    [0, 0],

    [91, 0],

    [0, 181],

    ["-9.81", -67.94],

    [NaN, -67.94],

    [null, null]

]) {

    test("Coordenadas invalidas bloqueadas", () => {

        assert.throws(

            () => validateCoordinates(
                ...coordinates
            ),

            error =>
                error.statusCode === 400
        );
    });
}

test("Frete convertido corretamente", () => {

    assert.equal(toCents(12.99), 1299);

    assert.equal(toCents(14.99), 1499);

    assert.equal(toCents(0), 0);
});

for (const value of [

    -1,

    "12.99",

    Infinity,

    12.999,

    undefined

]) {

    test("Valor monetario invalido rejeitado", () => {

        assert.throws(
            () => toCents(value)
        );
    });
}

test("Cotacao real observada normalizada", () => {

    const result =
        normalizeIfoodQuote(quote, now);

    assert.equal(result.feeInCents, 1299);

    assert.equal(result.currency, "BRL");

    assert.equal(result.distanceMeters, 1174);

    assert.equal(result.durationMinutes, 35);

    assert.equal(result.environment, "test");
});

test("Desconto e acrescimo reconciliados", () => {

    const result =
        normalizeIfoodQuote({

            ...quote,

            quote: {

                grossValue: 15,

                discount: 2,

                raise: 1,

                netValue: 14
            }

        }, now);

    assert.equal(result.feeInCents, 1400);
});

test("Valor liquido divergente rejeitado", () => {

    assert.throws(

        () => normalizeIfoodQuote({

            ...quote,

            quote: {

                ...quote.quote,

                netValue: 15
            }

        }, now),

        error =>

            error.code ===
                "IFOOD_QUOTE_AMOUNT_MISMATCH"
    );
});

test("Cotacao expirada rejeitada", () => {

    assert.throws(

        () => normalizeIfoodQuote({

            ...quote,

            expirationAt:
                new Date(now - 1000).toISOString()

        }, now)
    );
});

test("Prazo de entrega inconsistente rejeitado", () => {

    assert.throws(

        () => normalizeIfoodQuote({

            ...quote,

            deliveryTime: {

                min: 2000,

                max: 1000
            }

        }, now)
    );
});

test("Autenticacao compartilhada entre consultas simultaneas", async () => {

    let calls = 0;

    const client = createIfoodClient({

        env,

        now: () => now,

        fetchImpl: async (url, options) => {

            calls++;

            assert.ok(
                url.endsWith("/oauth/token")
            );

            assert.equal(
                options.method,
                "POST"
            );

            assert.equal(

                options.body.get("grantType"),

                "client_credentials"
            );

            return response({

                accessToken: "fixture-token",

                expiresIn: 21600
            });
        }
    });

    const tokens = await Promise.all([

        client.getAccessToken(),

        client.getAccessToken(),

        client.getAccessToken()
    ]);

    assert.deepEqual(tokens, [

        "fixture-token",

        "fixture-token",

        "fixture-token"
    ]);

    await client.getAccessToken();

    assert.equal(calls, 1);
});

test("Token renovado apos expiracao", async () => {

    let clock = now;

    let calls = 0;

    const client = createIfoodClient({

        env,

        now: () => clock,

        fetchImpl: async () => {

            calls++;

            return response({

                accessToken:
                    "token-" + calls,

                expiresIn: 120
            });
        }
    });

    assert.equal(

        await client.getAccessToken(),

        "token-1"
    );

    clock += 61000;

    assert.equal(

        await client.getAccessToken(),

        "token-2"
    );
});

test("Cotacao utiliza endpoint e coordenadas corretos", async () => {

    let calls = 0;

    const client = createIfoodClient({

        env,

        now: () => now,

        fetchImpl: async (url, options) => {

            calls++;

            if (url.endsWith("/oauth/token")) {

                return response({

                    accessToken: "fixture-token",

                    expiresIn: 21600
                });
            }

            const parsed = new URL(url);

            assert.equal(

                parsed.pathname,

                "/shipping/v1.0/merchants/" +

                    merchantId +

                    "/deliveryAvailabilities"
            );

            assert.equal(

                parsed.searchParams.get("latitude"),

                "-9.81"
            );

            assert.equal(

                parsed.searchParams.get("longitude"),

                "-67.94"
            );

            assert.equal(

                options.headers.Authorization,

                "Bearer fixture-token"
            );

            assert.equal(
                options.method,
                "GET"
            );

            return response(quote);
        }
    });

    const result = await client.createQuote({

        merchantId,

        latitude: -9.81,

        longitude: -67.94
    });

    assert.equal(result.feeInCents, 1299);

    assert.equal(result.merchantId, merchantId);

    assert.deepEqual(result.coordinates, {
        latitude: -9.81,
        longitude: -67.94
    });

    assert.equal(calls, 2);
});

test("Merchant invalido nao aciona API", async () => {

    let calls = 0;

    const client = createIfoodClient({

        env,

        fetchImpl: async () => {

            calls++;

            throw new Error("Chamada proibida");
        }
    });

    await assert.rejects(

        client.createQuote({

            merchantId: "invalid",

            latitude: -9.81,

            longitude: -67.94
        })
    );

    assert.equal(calls, 0);
});

test("HTTP 401 permite uma renovacao de token", async () => {

    let authentications = 0;

    let quotes = 0;

    const client = createIfoodClient({

        env,

        now: () => now,

        fetchImpl: async url => {

            if (url.endsWith("/oauth/token")) {

                authentications++;

                return response({

                    accessToken:
                        "token-" + authentications,

                    expiresIn: 21600
                });
            }

            quotes++;

            if (quotes === 1) {

                return response({}, 401);
            }

            return response(quote);
        }
    });

    const result = await client.createQuote({

        merchantId,

        latitude: -9.81,

        longitude: -67.94
    });

    assert.equal(result.feeInCents, 1299);

    assert.equal(authentications, 2);

    assert.equal(quotes, 2);
});

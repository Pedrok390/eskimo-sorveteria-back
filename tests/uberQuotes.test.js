"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const Store = require("../models/stores");

const authPath = require.resolve(
    "../services/uber/uberAuth"
);

const auth = require(authPath);

auth.getUberAccessToken =
    async () => "fixture-token";

const {
    createUberQuote
} = require("../services/uber/uberQuotes");

const storeId = "507f1f77bcf86cd799439011";

const address = {

    street: "Rua de Teste",

    number: "100",

    neighborhood: "Campinho",

    city: "Rio de Janeiro",

    state: "RJ",

    zipCode: "21300-000"
};

test("Servico utiliza exclusivamente a conta sandbox e preserva o frete", async () => {

    const previousFetch = global.fetch;

    const previousFind = Store.findById;

    const previousEnvironment = {};

    const environment = {

        UBER_ENV: "sandbox",

        UBER_CUSTOMER_ID: "fixture-account",

        UBER_TEST_CUSTOMER_ID: "fixture-account",

        UBER_CLIENT_ID: "fixture",

        UBER_CLIENT_SECRET: "fixture",

        UBER_DELIVERY_TEST_ENABLED: "false"
    };

    for (const [name, value] of Object.entries(environment)) {

        previousEnvironment[name] = process.env[name];

        process.env[name] = value;
    }

    let calls = 0;

    try {

        Store.findById = async id => {

            assert.equal(id, storeId);

            return {

                active: true,

                address
            };
        };

        global.fetch = async (url, options) => {

            calls++;

            assert.equal(

                url,

                "https://api.uber.com/v1/customers/fixture-account/delivery_quotes"
            );

            assert.equal(options.method, "POST");

            assert.equal(

                options.headers.Authorization,

                "Bearer fixture-token"
            );

            assert.ok(options.signal instanceof AbortSignal);

            const body = JSON.parse(options.body);

            assert.deepEqual(

                Object.keys(body).sort(),

                ["dropoff_address", "pickup_address"]
            );

            assert.equal(

                JSON.parse(body.pickup_address).country,

                "BR"
            );

            return {

                ok: true,

                async json() {

                    return {

                        id: "dqt_fixture",

                        fee: 1810,

                        currency: "brl",

                        currency_type: "BRL",

                        expires:
                            new Date(Date.now() + 600000)
                                .toISOString(),

                        duration: 30
                    };
                }
            };
        };

        const result = await createUberQuote({

            storeId,

            dropoffAddress: address
        });

        assert.equal(result.feeInCents, 1810);

        assert.equal(result.currency, "BRL");

        assert.equal(calls, 1);

        process.env.UBER_TEST_CUSTOMER_ID =
            "wrong-account";

        await assert.rejects(

            createUberQuote({

                storeId,

                dropoffAddress: address
            }),

            error => error.statusCode === 503
        );

        assert.equal(

            calls,

            1,

            "Ambiente invalido nao pode consultar Uber"
        );

    } finally {

        global.fetch = previousFetch;

        Store.findById = previousFind;

        for (const [name, value] of Object.entries(previousEnvironment)) {

            if (value === undefined) {

                delete process.env[name];

            } else {

                process.env[name] = value;
            }
        }
    }
});

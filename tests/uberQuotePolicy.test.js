"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {

    validateUberQuoteEnvironment,

    normalizeUberAddress,

    normalizeUberQuote

} = require("../services/uber/uberQuotePolicy");

const now = Date.now();

const env = {

    UBER_ENV: "sandbox",

    UBER_CUSTOMER_ID: "test-account",

    UBER_TEST_CUSTOMER_ID: "test-account",

    UBER_CLIENT_ID: "fixture",

    UBER_CLIENT_SECRET: "fixture",

    UBER_DELIVERY_TEST_ENABLED: "false"
};

const address = {

    street: " Avenida de Teste ",

    number: "100",

    complement: "",

    neighborhood: "Campinho",

    city: "Rio de Janeiro",

    state: "RJ",

    zipCode: "21300-000"
};

const quote = {

    id: "dqt_fixture",

    fee: 1810,

    currency: "brl",

    currency_type: "BRL",

    expires:
        new Date(now + 600000).toISOString(),

    duration: 30,

    pickup_duration: 10
};

test("Conta sandbox autorizada", () => {

    assert.equal(

        validateUberQuoteEnvironment(env),

        "test-account"
    );
});

test("Cotacao nao exige habilitar contratacao", () => {

    assert.equal(

        validateUberQuoteEnvironment({

            ...env,

            UBER_DELIVERY_TEST_ENABLED: "false"

        }),

        "test-account"
    );
});

for (const override of [

    { UBER_ENV: "production" },

    { UBER_ENV: undefined },

    { UBER_TEST_CUSTOMER_ID: "other-account" },

    { UBER_CUSTOMER_ID: "" },

    { UBER_CLIENT_ID: "" },

    { UBER_CLIENT_SECRET: "" }

]) {

    test("Ambiente invalido bloqueado: " + JSON.stringify(override), () => {

        assert.throws(

            () => validateUberQuoteEnvironment({

                ...env,

                ...override

            }),

            error => error.statusCode === 503
        );
    });
}

test("Endereco brasileiro normalizado", () => {

    assert.deepEqual(

        normalizeUberAddress(address),

        {

            street_address: [

                "Avenida de Teste, 100",

                "Campinho"
            ],

            city: "Rio de Janeiro",

            state: "RJ",

            zip_code: "21300000",

            country: "BR"
        }
    );
});

for (const override of [

    { street: "" },

    { number: "" },

    { city: "" },

    { state: "" },

    { zipCode: "123" },

    { zipCode: "123456789" },

    { zipCode: "abc21300000" },

    { street: { invalid: true } },

    { street: "Rua\nInvalida" }

]) {

    test("Endereco invalido bloqueado: " + JSON.stringify(override), () => {

        assert.throws(

            () => normalizeUberAddress({

                ...address,

                ...override

            }),

            error => error.statusCode === 400
        );
    });
}

test("Frete de 1810 centavos permanece intacto", () => {

    const result = normalizeUberQuote(quote, now);

    assert.equal(result.feeInCents, 1810);

    assert.equal(result.feeInCents / 100, 18.10);

    assert.equal(result.currency, "BRL");

    assert.equal(result.durationMinutes, 30);
});

for (const override of [

    { fee: -1 },

    { fee: 18.10 },

    { fee: "1810" },

    { currency: "USD" },

    { currency_type: "USD" },

    { currency: undefined, currency_type: undefined },

    { id: "" },

    { id: "del_invalid" },

    { expires: "invalid" },

    { expires: new Date(now).toISOString() },

    { live_mode: true }

]) {

    test("Cotacao invalida bloqueada: " + JSON.stringify(override), () => {

        assert.throws(

            () => normalizeUberQuote({

                ...quote,

                ...override

            }, now),

            error => error.statusCode === 502
        );
    });
}

test("Cotacao sem live_mode permanece compativel", () => {

    assert.equal(

        normalizeUberQuote(quote, now).feeInCents,

        1810
    );
});

test("Duracao desconhecida nao recebe valor inventado", () => {

    assert.equal(

        normalizeUberQuote({

            ...quote,

            duration: undefined

        }, now).durationMinutes,

        null
    );
});

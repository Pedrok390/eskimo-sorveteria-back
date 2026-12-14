"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {

    assertOnlineCheckoutAllowed,

    confirmOnlineCheckoutAllowed

} = require(
    "../services/stores/onlineCheckoutAccess"
);

const {

    quoteForCheckoutPreview

} = require(
    "../services/delivery/checkoutDeliveryPreview"
);

const {

    assertLalamovePayableQuote

} = require(
    "../services/lalamove/lalamovePayableQuotePolicy"
);

const {

    validateStartup

} = require("../config/environment");

const STORE =
    "111111111111111111111111";

const BUYER =
    "222222222222222222222222";

const NOW =
    1800000000000;

function fixture() {

    const env = {

        NODE_ENV: "development",

        JWT_SECRET: "synthetic-secret",

        APPROVAL_DATABASE:
            "eskimo_approval_test",

        MONGODB_URI:
            "mongodb://127.0.0.1:27017/eskimo_approval_test",

        PAYMENTS_V2_ENABLED: "true",

        MP_TEST_STORE_ID: STORE,

        MP_TEST_BUYER_CLIENT_ID: BUYER,

        MP_TEST_ACCESS_TOKEN:
            "synthetic-token",

        MP_TEST_MERCHANT_ACCOUNT:
            "synthetic-merchant",

        MP_TEST_WEBHOOK_SECRET:
            "synthetic-webhook",

        MP_TEST_COLLECTOR_ID: "1234",

        LALAMOVE_ENV: "sandbox",

        LALAMOVE_DELIVERY_ENABLED: "false",

        LALAMOVE_CHECKOUT_PAYMENT_ENABLED: "true",

        LALAMOVE_CHECKOUT_PREVIEW_ENABLED: "false",

        LALAMOVE_SANDBOX_DISPATCH_ENABLED: "false",

        LALAMOVE_MP_TEST_CONFIRMED: "true",

        LALAMOVE_PROVIDER_ACCOUNT:
            "synthetic-lalamove",

        LALAMOVE_API_KEY:
            "pk_test_synthetic",

        LALAMOVE_API_SECRET:
            "sk_test_synthetic"
    };

    const connection = {

        readyState: 1,

        name: "eskimo_approval_test",

        host: "127.0.0.1",

        db: {

            databaseName:
                "eskimo_approval_test"
        }
    };

    const store = {

        _id: STORE,

        active: true,

        onlineHours: null,

        deliverySettings: {

            provider: "lalamove",

            enabled: false,

            revision: 1
        }
    };

    const checkoutContext = {

        customerId: BUYER,

        expectedProvider: "lalamove",

        env,

        connection
    };

    return {

        env,

        connection,

        store,

        checkoutContext,

        storeModel: {

            async findById() {

                return store;
            }
        }
    };
}

test("Checkout V2 autorizado no banco local", () => {

    const f = fixture();

    const result = assertOnlineCheckoutAllowed(

        f.store,

        new Date(NOW),

        f.checkoutContext
    );

    assert.equal(result.open, true);
});

test("Checkout antigo permanece bloqueado", () => {

    const f = fixture();

    assert.throws(

        () => assertOnlineCheckoutAllowed(
            f.store,
            new Date(NOW)
        ),

        { code: "DELIVERY_UNAVAILABLE" }
    );
});

for (const change of [

    { NODE_ENV: "production" },

    { LALAMOVE_CHECKOUT_PAYMENT_ENABLED: "false" },

    { LALAMOVE_SANDBOX_DISPATCH_ENABLED: "true" },

    { LALAMOVE_DELIVERY_ENABLED: "true" },

    { MP_TEST_BUYER_CLIENT_ID: "another-customer" },

    { MP_TEST_STORE_ID: "another-store" }

]) {

    test(

        "Bloqueio financeiro: " +
            Object.keys(change)[0],

        () => {

            const f = fixture();

            Object.assign(f.env, change);

            assert.throws(

                () => assertOnlineCheckoutAllowed(

                    f.store,

                    new Date(NOW),

                    f.checkoutContext
                ),

                { code: "DELIVERY_UNAVAILABLE" }
            );
        }
    );
}

test("Banco divergente bloqueia checkout", () => {

    const f = fixture();

    f.connection.db.databaseName =
        "commercial";

    assert.throws(

        () => assertOnlineCheckoutAllowed(

            f.store,

            new Date(NOW),

            f.checkoutContext
        ),

        { code: "DELIVERY_UNAVAILABLE" }
    );
});

test("Troca para Uber nao autoriza checkout Lalamove", () => {

    const f = fixture();

    f.store.deliverySettings = {

        provider: "uber_direct",

        enabled: true,

        revision: 2
    };

    assert.throws(

        () => assertOnlineCheckoutAllowed(

            f.store,

            new Date(NOW),

            f.checkoutContext
        ),

        { code: "DELIVERY_UNAVAILABLE" }
    );
});

test("Confirmacao utiliza cliente e loja autorizados", async () => {

    const f = fixture();

    const result = await confirmOnlineCheckoutAllowed(

        STORE,

        {

            storeModel: f.storeModel,

            clock: () => new Date(NOW),

            checkoutContext: f.checkoutContext
        }
    );

    assert.equal(result.open, true);
});

test("Cotacao publica libera pagamento sem expor ID externo", async () => {

    const f = fixture();

    const result = await quoteForCheckoutPreview({

        ...f,

        storeId: STORE,

        customerId: BUYER,

        dropoffAddress: {},

        now: () => NOW,

        async quotePayment() {

            return {

                provider: "lalamove",

                environment: "test",

                previewOnly: false,

                quoteId: "external-quote",

                currency: "BRL",

                feeInCents: 838,

                expiresAt:
                    new Date(NOW + 300000).toISOString()
            };
        },

        async quoteStandard() {

            assert.fail("Fallback nao permitido");
        },

        async quoteLalamove() {

            assert.fail("Preview nao permitido");
        }
    });

    assert.equal(result.previewOnly, false);

    assert.equal(result.feeInCents, 838);

    assert.match(result.quoteId, /^display_/);

    assert.notEqual(
        result.quoteId,
        "external-quote"
    );
});

test("Cotacao publica nao aciona Uber durante homologacao", async () => {

    const f = fixture();

    f.store.deliverySettings = {

        provider: "uber_direct",

        enabled: true,

        revision: 1
    };

    await assert.rejects(

        quoteForCheckoutPreview({

            ...f,

            storeId: STORE,

            customerId: BUYER,

            async quoteStandard() {

                assert.fail("Fallback indevido");
            },

            async quotePayment() {

                assert.fail("Cotacao indevida");
            }
        }),

        { code: "DELIVERY_UNAVAILABLE" }
    );
});

test("Cotacao interna valida pode ser utilizada", () => {

    assert.equal(

        assertLalamovePayableQuote({

            delivery: {

                provider: "lalamove",

                quoteId: "actual-quotation"
            },

            expiresAt:
                new Date(NOW + 300000),

            now: NOW
        }),

        true
    );
});

for (const quoteId of [

    "preview_test",

    "display_test",

    "",

    "../invalid"

]) {

    test("Identificador nao contratavel: " + quoteId, () => {

        assert.throws(

            () => assertLalamovePayableQuote({

                delivery: {

                    provider: "lalamove",

                    quoteId
                },

                expiresAt:
                    new Date(NOW + 300000),

                now: NOW
            }),

            { code: "DELIVERY_UNAVAILABLE" }
        );
    });
}

test("Cotacao expirada nao gera novo pagamento", () => {

    assert.throws(

        () => assertLalamovePayableQuote({

            delivery: {

                provider: "lalamove",

                quoteId: "actual-quotation"
            },

            expiresAt:
                new Date(NOW - 1000),

            now: NOW
        }),

        { code: "DELIVERY_UNAVAILABLE" }
    );
});

test("Inicializacao local permitida", () => {

    const f = fixture();

    assert.ok(validateStartup(f.env));
});

for (const change of [

    { NODE_ENV: "production" },

    { MONGODB_URI: "mongodb://127.0.0.1:27017/commercial" },

    { LALAMOVE_MP_TEST_CONFIRMED: "false" },

    { LALAMOVE_SANDBOX_DISPATCH_ENABLED: "true" },

    { NODE_TLS_REJECT_UNAUTHORIZED: "0" }

]) {

    test(

        "Inicializacao bloqueada: " +
            Object.keys(change)[0],

        () => {

            const f = fixture();

            Object.assign(f.env, change);

            assert.throws(
                () => validateStartup(f.env)
            );
        }
    );
}

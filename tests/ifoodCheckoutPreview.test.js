"use strict";

const test = require("node:test");

const assert = require("node:assert/strict");

const {

    quoteForCheckoutPreview

} = require(
    "../services/delivery/checkoutDeliveryPreview"
);

const {

    assertNewDeliveryAllowed

} = require(
    "../services/delivery/deliverySettingsPolicy"
);

const STORE =
    "111111111111111111111111";

const CUSTOMER =
    "222222222222222222222222";

const MERCHANT =
    "75555c60-9ed3-466b-907f-d92962313af5";

function fixture() {

    let calls = 0;

    const store = {

        _id: STORE,

        active: true,

        deliverySettings: {

            provider: "ifood",

            enabled: false,

            revision: 1
        }
    };

    const args = {

        storeId: STORE,

        customerId: CUSTOMER,

        dropoffAddress: {

            street: "Endereco que nao deve ser enviado",

            latitude: 10,

            longitude: 20
        },

        env: {

            NODE_ENV: "development",

            APPROVAL_DATABASE: "eskimo_approval_test",

            MONGODB_URI:
                "mongodb://127.0.0.1:27017/eskimo_approval_test",

            IFOOD_ENV: "sandbox",

            IFOOD_DELIVERY_TEST_ENABLED: "false",

            IFOOD_CHECKOUT_PREVIEW_ENABLED: "true",

            PAYMENTS_V2_ENABLED: "true",

            MP_TEST_STORE_ID: STORE,

            MP_TEST_BUYER_CLIENT_ID: CUSTOMER
        },

        connection: {

            readyState: 1,

            name: "eskimo_approval_test",

            host: "127.0.0.1"
        },

        storeModel: {

            findById: async () => store
        },

        getClient() {

            return {

                async getMerchant(id) {

                    assert.equal(id, MERCHANT);

                    return {

                        id,

                        name: "Teste - ESKIMO COMERC-SHP-v2",

                        status: "DISABLED"
                    };
                },

                async createQuote(input) {

                    calls++;

                    assert.deepEqual(input, {

                        merchantId: MERCHANT,

                        latitude: -9.813384,

                        longitude: -67.948589
                    });

                    return {

                        provider: "ifood",

                        environment: "test",

                        merchantId: MERCHANT,

                        quoteId: "external-fixture",

                        currency: "BRL",

                        feeInCents: 1299,

                        durationMinutes: 35,

                        coordinates: {

                            latitude: -9.813384,

                            longitude: -67.948589
                        },

                        expiresAt: new Date(

                            Date.now() + 3600000

                        ).toISOString()
                    };
                }
            };
        }
    };

    return {

        args,

        store,

        calls: () => calls
    };
}

test("Cotacao experimental retorna valor e bloqueio de pagamento", async () => {

    const f = fixture();

    const result = await quoteForCheckoutPreview(
        f.args
    );

    assert.equal(result.provider, "ifood");

    assert.equal(result.previewOnly, true);

    assert.equal(result.feeInCents, 1299);

    assert.match(result.quoteId, /^preview_/);

    assert.equal(f.calls(), 1);

    assert.equal(

        Object.hasOwn(result, "merchantId"),

        false
    );
});

test("Cotacao experimental nao utiliza endereco real", async () => {

    const f = fixture();

    await quoteForCheckoutPreview(f.args);

    assert.equal(f.calls(), 1);
});

for (const alteration of [

    { NODE_ENV: "production" },

    { IFOOD_ENV: "production" },

    { IFOOD_CHECKOUT_PREVIEW_ENABLED: "false" },

    { IFOOD_DELIVERY_TEST_ENABLED: "true" },

    { PAYMENTS_V2_ENABLED: "false" },

    { MP_TEST_STORE_ID: "333333333333333333333333" },

    { MP_TEST_BUYER_CLIENT_ID: "333333333333333333333333" },

    { APPROVAL_DATABASE: "commercial" }

]) {

    test("Configuracao experimental invalida bloqueada", async () => {

        const f = fixture();

        Object.assign(
            f.args.env,
            alteration
        );

        await assert.rejects(

            quoteForCheckoutPreview(f.args),

            {

                code: "DELIVERY_UNAVAILABLE"
            }
        );

        assert.equal(f.calls(), 0);
    });
}

test("Banco comercial nao permite cotacao experimental", async () => {

    const f = fixture();

    f.args.connection.name = "commercial";

    await assert.rejects(

        quoteForCheckoutPreview(f.args),

        {

            code: "DELIVERY_UNAVAILABLE"
        }
    );

    assert.equal(f.calls(), 0);
});

test("Cliente diferente do comprador de teste bloqueado", async () => {

    const f = fixture();

    f.args.customerId =
        "333333333333333333333333";

    await assert.rejects(

        quoteForCheckoutPreview(f.args),

        {

            code: "DELIVERY_UNAVAILABLE"
        }
    );

    assert.equal(f.calls(), 0);
});

test("iFood permanece bloqueado para pagamentos", () => {

    const f = fixture();

    assert.throws(

        () => assertNewDeliveryAllowed(f.store),

        {

            code: "DELIVERY_UNAVAILABLE"
        }
    );
});

test("Ativacao indevida nao libera cotacao experimental", async () => {

    const f = fixture();

    f.store.deliverySettings.enabled = true;

    await assert.rejects(

        quoteForCheckoutPreview(f.args),

        {

            code: "DELIVERY_UNAVAILABLE"
        }
    );

    assert.equal(f.calls(), 0);
});

test("Mudanca de configuracao invalida cotacao", async () => {

    const f = fixture();

    let reads = 0;

    f.args.storeModel.findById = async () => ({

        ...f.store,

        deliverySettings: {

            ...f.store.deliverySettings,

            revision: ++reads
        }
    });

    await assert.rejects(

        quoteForCheckoutPreview(f.args),

        {

            code: "DELIVERY_UNAVAILABLE"
        }
    );
});

test("Uber Direct continua utilizando cotacao normal", async () => {

    const f = fixture();

    f.store.deliverySettings.provider =
        "uber_direct";

    f.store.deliverySettings.enabled = true;

    f.args.quoteStandard = async input => {

        assert.equal(input.storeId, STORE);

        assert.equal(

            input.dropoffAddress,

            f.args.dropoffAddress
        );

        return {

            provider: "uber_direct",

            feeInCents: 1810
        };
    };

    const result = await quoteForCheckoutPreview(
        f.args
    );

    assert.equal(result.provider, "uber_direct");

    assert.equal(result.feeInCents, 1810);

    assert.equal(f.calls(), 0);
});

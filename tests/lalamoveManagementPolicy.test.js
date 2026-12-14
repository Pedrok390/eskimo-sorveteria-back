"use strict";

const test = require("node:test");

const assert = require("node:assert/strict");

const {

    managementAllowed,

    canDispatch,

    serializeLalamoveDelivery

} = require(
    "../services/lalamove/lalamoveManagementPolicy"
);

const {

    quoteLalamoveForDispatch

} = require(
    "../services/lalamove/lalamoveCheckoutPreview"
);

function fixture() {

    const storeId =
        "111111111111111111111111";

    const customerId =
        "222222222222222222222222";

    const orderId =
        "333333333333333333333333";

    const address = {

        street: "Rua Teste",

        number: "100",

        city: "Rio de Janeiro",

        state: "RJ",

        zipCode: "23070221"
    };

    return {

        env: {

            NODE_ENV: "development",

            APPROVAL_DATABASE:
                "eskimo_approval_test",

            MONGODB_URI:
                "mongodb://127.0.0.1:27017/eskimo_approval_test",

            PAYMENTS_V2_ENABLED: "true",

            MP_TEST_STORE_ID: storeId,

            MP_TEST_BUYER_CLIENT_ID: customerId,

            LALAMOVE_APPROVAL_ORDER_ID: orderId,

            LALAMOVE_PROVIDER_ACCOUNT:
                "synthetic-lalamove",

            LALAMOVE_ENV: "sandbox",

            LALAMOVE_DELIVERY_ENABLED: "false",

            LALAMOVE_SANDBOX_DISPATCH_ENABLED: "true",

            LALAMOVE_CHECKOUT_PREVIEW_ENABLED: "false",

            LALAMOVE_API_KEY: "pk_test_synthetic",

            LALAMOVE_API_SECRET: "sk_test_synthetic"
        },

        connection: {

            readyState: 1,

            host: "127.0.0.1",

            name: "eskimo_approval_test",

            db: {

                databaseName: "eskimo_approval_test"
            }
        },

        store: {

            _id: storeId,

            active: true,

            address,

            deliverySettings: {

                provider: "lalamove",

                enabled: false,

                revision: 1
            }
        },

        order: {

            _id: orderId,

            store: storeId,

            client: customerId,

            channel: "online",

            fulfillmentMethod: "delivery",

            paymentStatus: "paid",

            paymentSchemaVersion: 2,

            paymentEnvironment: "test",

            status: "preparing",

            stockReservation: {

                status: "consumed"
            },

            customer: {

                address: {

                    ...address,

                    number: "200"
                }
            },

            delivery: {

                provider: "lalamove",

                status: "quoted",

                deliveryId: null
            }
        },

        delivery: null
    };
}

test(
    "Pedido autorizado pode solicitar Lalamove",
    () => assert.equal(
        canDispatch(fixture()),
        true
    )
);

for (const alteration of [

    { NODE_ENV: "production" },

    { LALAMOVE_ENV: "production" },

    { LALAMOVE_DELIVERY_ENABLED: "true" },

    { LALAMOVE_SANDBOX_DISPATCH_ENABLED: "false" },

    { LALAMOVE_CHECKOUT_PREVIEW_ENABLED: "true" },

    { PAYMENTS_V2_ENABLED: "false" },

    { MP_TEST_STORE_ID: "444444444444444444444444" },

    { LALAMOVE_APPROVAL_ORDER_ID: "444444444444444444444444" }

]) {

    test(

        "Ambiente bloqueado: " +
            Object.keys(alteration)[0],

        () => {

            const f = fixture();

            Object.assign(f.env, alteration);

            assert.equal(
                canDispatch(f),
                false
            );
        }
    );
}

for (const alteration of [

    { fulfillmentMethod: "pickup" },

    { paymentStatus: "unpaid" },

    { paymentEnvironment: "production" },

    { paymentSchemaVersion: 1 },

    { status: "confirmed" },

    { client: "444444444444444444444444" },

    { stockReservation: { status: "reserved" } },

    { delivery: { provider: "uber_direct", status: "quoted" } },

    { delivery: { provider: "lalamove", status: "dispatching" } }

]) {

    test(

        "Pedido bloqueado: " +
            JSON.stringify(alteration),

        () => {

            const f = fixture();

            Object.assign(
                f.order,
                alteration
            );

            assert.equal(
                canDispatch(f),
                false
            );
        }
    );
}

test(
    "Entrega existente bloqueia nova contratacao",
    () => {

        const f = fixture();

        f.delivery = {

            status: "needs_review"
        };

        assert.equal(canDispatch(f), false);
    }
);

test(
    "Banco comercial bloqueado",
    () => {

        const f = fixture();

        f.connection.name = "commercial";

        assert.equal(canDispatch(f), false);
    }
);

test(
    "Serializacao nao expoe credenciais ou dados internos",
    () => {

        const result =
            serializeLalamoveDelivery({

                status: "registered",

                providerStatus:
                    "ASSIGNING_DRIVER",

                providerDeliveryId:
                    "3650237677443994376",

                quotedFeeInCents: 838,

                providerFeeInCents: 838,

                providerAccount:
                    "private-account",

                idempotencyKey:
                    "private-key",

                apiSecret:
                    "private-secret"
            });

        assert.equal(

            result.providerDeliveryId,

            "3650237677443994376"
        );

        for (const field of [

            "providerAccount",

            "idempotencyKey",

            "apiSecret"

        ]) {

            assert.equal(

                Object.hasOwn(result, field),

                false
            );
        }
    }
);

test(
    "Cotacao interna utiliza enderecos verificados",
    async () => {

        const f = fixture();

        let geocoding = 0;

        let requests = 0;

        const quote = await quoteLalamoveForDispatch({

            ...f,

            async resolveCoordinates() {

                geocoding++;

                return {

                    latitude: -22.90,

                    longitude: -43.55
                };
            },

            getClient() {

                return {

                    async createQuote(input) {

                        requests++;

                        assert.equal(

                            input.serviceType,

                            "LALAGO"
                        );

                        assert.equal(

                            input.thermalBag,

                            true
                        );

                        assert.equal(

                            input.stops.length,

                            2
                        );

                        return {

                            quoteId: "internal-test"
                        };
                    }
                };
            }
        });

        assert.equal(geocoding, 2);

        assert.equal(requests, 1);

        assert.equal(

            quote.quoteId,

            "internal-test"
        );
    }
);

test(
    "Pedido de retirada nao realiza geocodificacao",
    async () => {

        const f = fixture();

        f.order.fulfillmentMethod = "pickup";

        let calls = 0;

        await assert.rejects(

            quoteLalamoveForDispatch({

                ...f,

                async resolveCoordinates() {

                    calls++;
                }
            })
        );

        assert.equal(calls, 0);
    }
);

"use strict";

const test = require("node:test");

const assert = require("node:assert/strict");

const {

    readDeliverySettings,

    validateDeliverySettingsInput,

    describeDeliverySettings,

    assertNewDeliveryAllowed

} = require(

    "../services/delivery/deliverySettingsPolicy"
);

const {

    quoteForNewDelivery

} = require(

    "../services/delivery/deliveryProvider"
);

const {

    quoteForCheckoutPreview

} = require(

    "../services/delivery/checkoutDeliveryPreview"
);

const {

    quoteLalamoveCheckoutPreview

} = require(

    "../services/lalamove/lalamoveCheckoutPreview"
);

const STORE =
    "111111111111111111111111";

const CUSTOMER =
    "222222222222222222222222";

const NOW = 1800000000000;

function fixture() {

    let quotes = 0;

    let geocoding = 0;

    const address = {

        street: "Rua Teste",

        number: "100",

        neighborhood: "Bairro Teste",

        city: "Rio de Janeiro",

        state: "RJ",

        zipCode: "23070221"
    };

    const store = {

        _id: STORE,

        active: true,

        address,

        deliverySettings: {

            provider: "lalamove",

            enabled: false,

            revision: 1
        }
    };

    const externalQuote = {

        provider: "lalamove",

        environment: "test",

        serviceType: "LALAGO",

        thermalBag: true,

        dispatchAllowed: false,

        quoteId: "external-quotation",

        stopIds: ["1001", "1002"],

        currency: "BRL",

        feeInCents: 838,

        expiresAt:

            new Date(NOW + 300000)
                .toISOString()
    };

    const args = {

        storeId: STORE,

        customerId: CUSTOMER,

        store,

        dropoffAddress: {

            ...address,

            number: "200",

            latitude: 10,

            longitude: 20,

            complement: "Dado desnecessario"
        },

        env: {

            NODE_ENV: "development",

            APPROVAL_DATABASE:
                "eskimo_approval_test",

            MONGODB_URI:
                "mongodb://127.0.0.1:27017/eskimo_approval_test",

            PAYMENTS_V2_ENABLED: "true",

            MP_TEST_STORE_ID: STORE,

            MP_TEST_BUYER_CLIENT_ID: CUSTOMER,

            LALAMOVE_ENV: "sandbox",

            LALAMOVE_DELIVERY_ENABLED: "false",

            LALAMOVE_CHECKOUT_PREVIEW_ENABLED: "true",

            LALAMOVE_SANDBOX_DISPATCH_ENABLED: "false",

            LALAMOVE_API_KEY:
                "pk_test_synthetic",

            LALAMOVE_API_SECRET:
                "sk_test_synthetic"
        },

        connection: {

            readyState: 1,

            name: "eskimo_approval_test",

            host: "127.0.0.1"
        },

        storeModel: {

            async findById() {

                return store;
            }
        },

        async resolveCoordinates(input) {

            geocoding++;

            assert.equal(

                Object.hasOwn(input.address, "latitude"),

                false
            );

            assert.equal(

                Object.hasOwn(input.address, "longitude"),

                false
            );

            assert.equal(

                Object.hasOwn(input.address, "complement"),

                false
            );

            return {

                latitude:

                    geocoding === 1

                        ? -22.90

                        : -22.91,

                longitude: -43.55
            };
        },

        getClient() {

            return {

                async createQuote(input) {

                    quotes++;

                    assert.equal(

                        input.serviceType,

                        "LALAGO"
                    );

                    assert.equal(

                        input.thermalBag,

                        true
                    );

                    assert.equal(

                        input.stops[0].coordinates.lat,

                        "-22.9"
                    );

                    assert.equal(

                        input.stops[1].coordinates.lat,

                        "-22.91"
                    );

                    return externalQuote;
                }
            };
        },

        now: () => NOW
    };

    return {

        args,

        store,

        externalQuote,

        quotes: () => quotes,

        geocoding: () => geocoding
    };
}

// =====================================
// CONFIGURACAO
// =====================================

test(
    "Loja antiga preserva Uber Direct",
    () => {

        assert.deepEqual(

            readDeliverySettings({ active: true }),

            {

                provider: "uber_direct",

                enabled: true,

                revision: 0
            }
        );
    }
);

test(
    "Lalamove pode ser selecionada em homologacao",
    () => {

        const result =
            validateDeliverySettingsInput({

                provider: "lalamove",

                enabled: false,

                revision: 0
            });

        assert.equal(

            result.provider,

            "lalamove"
        );
    }
);

test(
    "Ativacao comercial Lalamove bloqueada",
    () => {

        assert.throws(

            () => validateDeliverySettingsInput({

                provider: "lalamove",

                enabled: true,

                revision: 0
            }),

            {

                code:
                    "LALAMOVE_ACTIVATION_PENDING"
            }
        );
    }
);

test(
    "Configuracao nao recebe credenciais",
    () => {

        assert.throws(

            () => validateDeliverySettingsInput({

                provider: "lalamove",

                enabled: false,

                revision: 0,

                apiKey: "synthetic"
            }),

            {

                code:
                    "DELIVERY_SETTINGS_INVALID"
            }
        );
    }
);

test(
    "Lalamove permanece pendente de ativacao",
    () => {

        const f = fixture();

        const result =
            describeDeliverySettings(f.store);

        assert.equal(

            result.integrationStatus,

            "pending_activation"
        );

        assert.equal(

            result.effectiveEnabled,

            false
        );
    }
);

// =====================================
// PAGAMENTOS E FALLBACK BLOQUEADOS
// =====================================

for (const enabled of [false, true]) {

    test(

        "Lalamove nao permite novos pagamentos: " + enabled,

        () => {

            const f = fixture();

            f.store.deliverySettings.enabled =
                enabled;

            assert.throws(

                () => assertNewDeliveryAllowed(f.store),

                {

                    code: "DELIVERY_UNAVAILABLE"
                }
            );
        }
    );
}

test(
    "Lalamove nao aciona Uber como fallback",
    async () => {

        const f = fixture();

        let calls = 0;

        await assert.rejects(

            quoteForNewDelivery({

                storeId: STORE,

                dropoffAddress: {},

                storeModel: f.args.storeModel,

                async quoteUber() {

                    calls++;
                }
            }),

            {

                code: "DELIVERY_UNAVAILABLE"
            }
        );

        assert.equal(calls, 0);
    }
);

// =====================================
// COTACAO
// =====================================

test(
    "Preview retorna somente dados publicos",
    async () => {

        const f = fixture();

        const result =
            await quoteLalamoveCheckoutPreview(f.args);

        assert.equal(

            result.provider,

            "lalamove"
        );

        assert.equal(result.previewOnly, true);

        assert.equal(result.feeInCents, 838);

        assert.equal(result.durationMinutes, null);

        assert.match(result.quoteId, /^preview_/);

        assert.equal(f.quotes(), 1);

        assert.equal(f.geocoding(), 2);

        assert.equal(

            Object.hasOwn(result, "stopIds"),

            false
        );

        assert.equal(

            Object.hasOwn(result, "dispatchAllowed"),

            false
        );
    }
);

test(
    "Roteamento seleciona Lalamove sem acionar Uber ou iFood",
    async () => {

        const f = fixture();

        const result =
            await quoteForCheckoutPreview({

                ...f.args,

                quoteLalamove(input) {

                    return quoteLalamoveCheckoutPreview({

                        ...f.args,

                        ...input
                    });
                },

                quoteStandard() {

                    assert.fail("Uber acionada indevidamente");
                },

                getClient() {

                    assert.fail("iFood acionado indevidamente");
                }
            });

        assert.equal(

            result.provider,

            "lalamove"
        );

        assert.equal(f.quotes(), 1);
    }
);

// =====================================
// BLOQUEIOS ANTES DE REQUISICOES
// =====================================

for (const alteration of [

    { NODE_ENV: "production" },

    { APPROVAL_DATABASE: "commercial" },

    { MONGODB_URI: "mongodb://127.0.0.1:27017/commercial" },

    { PAYMENTS_V2_ENABLED: "false" },

    { MP_TEST_STORE_ID: "333333333333333333333333" },

    { MP_TEST_BUYER_CLIENT_ID: "333333333333333333333333" },

    { LALAMOVE_ENV: "production" },

    { LALAMOVE_DELIVERY_ENABLED: "true" },

    { LALAMOVE_CHECKOUT_PREVIEW_ENABLED: "false" },

    { LALAMOVE_SANDBOX_DISPATCH_ENABLED: "true" },

    { LALAMOVE_API_KEY: "pk_prod_synthetic" }

]) {

    test(

        "Ambiente invalido bloqueado: " +

            Object.keys(alteration)[0],

        async () => {

            const f = fixture();

            Object.assign(

                f.args.env,

                alteration
            );

            await assert.rejects(

                quoteLalamoveCheckoutPreview(f.args),

                {

                    code: "DELIVERY_UNAVAILABLE"
                }
            );

            assert.equal(f.quotes(), 0);

            assert.equal(f.geocoding(), 0);
        }
    );
}

test(
    "Banco comercial bloqueado",
    async () => {

        const f = fixture();

        f.args.connection.name = "commercial";

        await assert.rejects(

            quoteLalamoveCheckoutPreview(f.args),

            {

                code: "DELIVERY_UNAVAILABLE"
            }
        );

        assert.equal(f.geocoding(), 0);

        assert.equal(f.quotes(), 0);
    }
);

test(
    "Cliente diferente do comprador de teste bloqueado",
    async () => {

        const f = fixture();

        f.args.customerId =
            "333333333333333333333333";

        await assert.rejects(

            quoteLalamoveCheckoutPreview(f.args),

            {

                code: "DELIVERY_UNAVAILABLE"
            }
        );

        assert.equal(f.geocoding(), 0);

        assert.equal(f.quotes(), 0);
    }
);

test(
    "Falha de geocodificacao nao aciona Lalamove",
    async () => {

        const f = fixture();

        f.args.resolveCoordinates = async () => {

            throw new Error(
                "Endereco impreciso"
            );
        };

        await assert.rejects(

            quoteLalamoveCheckoutPreview(f.args),

            {

                code: "DELIVERY_UNAVAILABLE"
            }
        );

        assert.equal(f.quotes(), 0);
    }
);

test(
    "Endereco incompleto bloqueia cotacao",
    async () => {

        const f = fixture();

        f.args.dropoffAddress.number = "";

        await assert.rejects(

            quoteLalamoveCheckoutPreview(f.args),

            {

                code: "DELIVERY_UNAVAILABLE"
            }
        );

        assert.equal(f.quotes(), 0);

        assert.equal(f.geocoding(), 0);
    }
);

test(
    "Mudanca de configuracao durante geocodificacao bloqueia cotacao",
    async () => {

        const f = fixture();

        f.args.storeModel.findById = async () => ({

            ...f.store,

            deliverySettings: {

                ...f.store.deliverySettings,

                revision: 2
            }
        });

        await assert.rejects(

            quoteLalamoveCheckoutPreview(f.args),

            {

                code: "DELIVERY_UNAVAILABLE"
            }
        );

        assert.equal(f.quotes(), 0);
    }
);

test(
    "Mudanca de configuracao durante cotacao invalida resultado",
    async () => {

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

            quoteLalamoveCheckoutPreview(f.args),

            {

                code: "DELIVERY_UNAVAILABLE"
            }
        );

        assert.equal(f.quotes(), 1);
    }
);

// =====================================
// VALIDACAO DAS RESPOSTAS
// =====================================

for (const alteration of [

    { thermalBag: false },

    { dispatchAllowed: true },

    { environment: "production" },

    { currency: "USD" },

    { serviceType: "LALAGOFOUR" },

    { feeInCents: -1 },

    { feeInCents: 8.38 },

    { expiresAt: new Date(NOW - 1000).toISOString() }

]) {

    test(

        "Cotacao invalida bloqueada: " +

            JSON.stringify(alteration),

        async () => {

            const f = fixture();

            Object.assign(

                f.externalQuote,

                alteration
            );

            await assert.rejects(

                quoteLalamoveCheckoutPreview(f.args),

                {

                    code: "DELIVERY_UNAVAILABLE"
                }
            );
        }
    );
}


// =====================================
// COTACAO FINANCEIRA LALAMOVE
// =====================================

const {

    quoteLalamoveForPayment

} = require(
    "../services/lalamove/lalamoveCheckoutPreview"
);

const {

    quoteForV2Delivery

} = require(
    "../services/delivery/checkoutFinancialQuote"
);

const {

    renewLalamovePaidQuote

} = require(
    "../services/lalamove/lalamovePaidQuote"
);

function paymentFixture() {

    const f = fixture();

    Object.assign(f.args.env, {

        LALAMOVE_CHECKOUT_PAYMENT_ENABLED: "true",

        LALAMOVE_CHECKOUT_PREVIEW_ENABLED: "false",

        LALAMOVE_SANDBOX_DISPATCH_ENABLED: "false",

        LALAMOVE_PROVIDER_ACCOUNT:
            "synthetic-lalamove"
    });

    f.args.connection.db = {

        databaseName: "eskimo_approval_test"
    };

    return f;
}

test(
    "Cotacao financeira utiliza identificador externo",
    async () => {

        const f = paymentFixture();

        const result =
            await quoteLalamoveForPayment(f.args);

        assert.equal(result.provider, "lalamove");

        assert.equal(result.previewOnly, false);

        assert.equal(

            result.quoteId,

            f.externalQuote.quoteId
        );

        assert.equal(result.feeInCents, 838);

        assert.equal(result.settingsRevision, 1);

        assert.equal(

            Object.hasOwn(result, "stopIds"),

            false
        );
    }
);

for (const change of [

    { NODE_ENV: "production" },

    { LALAMOVE_CHECKOUT_PAYMENT_ENABLED: "false" },

    { LALAMOVE_CHECKOUT_PREVIEW_ENABLED: "true" },

    { LALAMOVE_SANDBOX_DISPATCH_ENABLED: "true" },

    { LALAMOVE_DELIVERY_ENABLED: "true" },

    { MP_TEST_BUYER_CLIENT_ID: "444444444444444444444444" },

    { MP_TEST_STORE_ID: "444444444444444444444444" },

    { LALAMOVE_PROVIDER_ACCOUNT: "" }

]) {

    test(

        "Cotacao financeira bloqueada: " +
            Object.keys(change)[0],

        async () => {

            const f = paymentFixture();

            Object.assign(f.args.env, change);

            await assert.rejects(

                quoteLalamoveForPayment(f.args),

                {

                    code: "DELIVERY_UNAVAILABLE"
                }
            );

            assert.equal(f.quotes(), 0);
        }
    );
}

test(
    "Cotacao financeira bloqueia banco divergente",
    async () => {

        const f = paymentFixture();

        f.args.connection.db.databaseName =
            "commercial";

        await assert.rejects(

            quoteLalamoveForPayment(f.args),

            {

                code: "DELIVERY_UNAVAILABLE"
            }
        );

        assert.equal(f.quotes(), 0);
    }
);

test(
    "Preview nao pode ser convertido em cotacao financeira",
    async () => {

        const f = paymentFixture();

        f.externalQuote.quoteId =
            "preview_invalid";

        await assert.rejects(

            quoteLalamoveForPayment(f.args),

            {

                code: "DELIVERY_UNAVAILABLE"
            }
        );
    }
);

test(
    "Roteamento financeiro nao aciona Uber para Lalamove",
    async () => {

        const f = paymentFixture();

        const result = await quoteForV2Delivery({

            ...f.args,

            expectedProvider: "lalamove",

            quoteLalamove: options =>

                quoteLalamoveForPayment({

                    ...options,

                    resolveCoordinates:
                        f.args.resolveCoordinates,

                    getClient: f.args.getClient,

                    now: f.args.now
                }),

            async quoteStandard() {

                assert.fail("Fallback Uber indevido");
            }
        });

        assert.equal(result.provider, "lalamove");

        assert.equal(result.feeInCents, 838);
    }
);

test(
    "Mudanca de prestador bloqueia cotacao",
    async () => {

        const f = paymentFixture();

        await assert.rejects(

            quoteForV2Delivery({

                ...f.args,

                expectedProvider: "uber_direct",

                async quoteStandard() {

                    assert.fail("Cotacao indevida");
                }
            }),

            {

                code: "DELIVERY_UNAVAILABLE"
            }
        );
    }
);

function renewalFixture() {

    const f = paymentFixture();

    let calls = 0;

    let writes = 0;

    const order = {

        _id: "333333333333333333333333",

        store: STORE,

        client: CUSTOMER,

        channel: "online",

        paymentSchemaVersion: 2,

        paymentEnvironment: "test",

        paymentStatus: "paid",

        paymentRevision: 1,

        status: "pending",

        fulfillmentMethod: "delivery",

        total: 28.38,

        deliveryFee: 8.38,

        stockReservation: {

            status: "reserved"
        },

        customer: {

            address: f.args.dropoffAddress
        },

        delivery: {

            provider: "lalamove",

            status: "quoted",

            deliveryId: null,

            quoteId: "old-quote",

            quoteExpiresAt:
                new Date(NOW - 1000)
        }
    };

    const nextQuote = {

        provider: "lalamove",

        environment: "test",

        previewOnly: false,

        currency: "BRL",

        settingsRevision: 1,

        quoteId: "new-quote",

        feeInCents: 838,

        expiresAt:
            new Date(NOW + 300000).toISOString()
    };

    const args = {

        order,

        env: f.args.env,

        connection: f.args.connection,

        storeModel: f.args.storeModel,

        now: () => NOW,

        Delivery: {

            async exists() {

                return false;
            }
        },

        async quotePayment() {

            calls++;

            return nextQuote;
        },

        Order: {

            async findOneAndUpdate(filter, update) {

                writes++;

                assert.equal(

                    filter.paymentRevision,

                    1
                );

                assert.equal(

                    filter["delivery.provider"],

                    "lalamove"
                );

                assert.equal(

                    filter.client,

                    CUSTOMER
                );

                assert.equal(

                    Object.hasOwn(update.$set, "total"),

                    false
                );

                assert.equal(

                    Object.hasOwn(update.$set, "deliveryFee"),

                    false
                );

                assert.equal(

                    Object.hasOwn(update.$set, "paymentStatus"),

                    false
                );

                return {

                    ...order,

                    fields: update.$set
                };
            }
        }
    };

    return {

        args,

        order,

        nextQuote,

        calls: () => calls,

        writes: () => writes
    };
}

test(
    "Cotacao paga valida nao consulta transportadora",
    async () => {

        const f = renewalFixture();

        f.order.delivery.quoteExpiresAt =
            new Date(NOW + 300000);

        const result =
            await renewLalamovePaidQuote(f.args);

        assert.equal(result.status, "valid");

        assert.equal(f.calls(), 0);

        assert.equal(f.writes(), 0);
    }
);

test(
    "Cotacao paga expirada renova pelo mesmo valor",
    async () => {

        const f = renewalFixture();

        const result =
            await renewLalamovePaidQuote(f.args);

        assert.equal(result.status, "renewed");

        assert.equal(result.differenceInCents, 0);

        assert.equal(

            result.order.fields["delivery.quoteId"],

            "new-quote"
        );

        assert.equal(f.calls(), 1);

        assert.equal(f.writes(), 1);
    }
);

for (const fee of [900, 700]) {

    test(

        "Frete divergente exige revisao: " + fee,

        async () => {

            const f = renewalFixture();

            f.nextQuote.feeInCents = fee;

            const result =
                await renewLalamovePaidQuote(f.args);

            assert.equal(

                result.status,

                "needs_review"
            );

            assert.equal(

                result.order.fields["delivery.status"],

                "quote_review"
            );

            assert.equal(

                result.order.fields["delivery.reviewReason"],

                "lalamove_paid_fee_changed"
            );

            assert.equal(result.order.total, 28.38);

            assert.equal(result.order.deliveryFee, 8.38);
        }
    );
}

test(
    "Pedido de outro comprador nao renova cotacao",
    async () => {

        const f = renewalFixture();

        f.order.client =
            "444444444444444444444444";

        const result =
            await renewLalamovePaidQuote(f.args);

        assert.equal(result.status, "needs_review");

        assert.equal(f.calls(), 0);

        assert.equal(f.writes(), 0);
    }
);

test(
    "Entrega existente bloqueia renovacao",
    async () => {

        const f = renewalFixture();

        f.args.Delivery.exists = async () => true;

        const result =
            await renewLalamovePaidQuote(f.args);

        assert.equal(result.status, "needs_review");

        assert.equal(f.calls(), 0);

        assert.equal(f.writes(), 0);
    }
);

test(
    "Revisao concorrente impede sobrescrita",
    async () => {

        const f = renewalFixture();

        f.args.Order.findOneAndUpdate =
            async () => null;

        await assert.rejects(

            renewLalamovePaidQuote(f.args),

            {

                code: "LALAMOVE_QUOTE_REVISION_CONFLICT"
            }
        );
    }
);

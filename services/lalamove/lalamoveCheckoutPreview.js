"use strict";

const {
    randomUUID
} = require("node:crypto");

const {

    readDeliverySettings,

    deliveryError

} = require(
    "../delivery/deliverySettingsPolicy"
);

const {

    resolveDeliveryCoordinates

} = require(
    "../delivery/deliveryGeocoding"
);

const {

    createLalamoveClient

} = require("./lalamoveClient");

const {

    validateEnvironment

} = require("./lalamovePolicy");

const DATABASE =
    "eskimo_approval_test";

const DATABASE_URI =
    "mongodb://127.0.0.1:27017/" + DATABASE;

function unavailable() {

    return deliveryError(

        "Cotacao experimental da Lalamove indisponivel.",

        "DELIVERY_UNAVAILABLE",

        409
    );
}

// =====================================
// PROTEGER AMBIENTE DE APROVACAO
// =====================================

function assertPreviewAllowed({

    env,

    connection,

    store,

    storeId,

    customerId

}) {

    if (

        env.NODE_ENV !== "development" ||

        env.APPROVAL_DATABASE !== DATABASE ||

        env.MONGODB_URI !== DATABASE_URI ||

        connection?.readyState !== 1 ||

        connection.name !== DATABASE ||

        connection.host !== "127.0.0.1" ||

        env.LALAMOVE_CHECKOUT_PREVIEW_ENABLED !== "true" ||

        env.LALAMOVE_SANDBOX_DISPATCH_ENABLED === "true" ||

        env.PAYMENTS_V2_ENABLED !== "true" ||

        !/^[a-f0-9]{24}$/i.test(String(storeId)) ||

        !/^[a-f0-9]{24}$/i.test(String(customerId)) ||

        String(storeId) !== env.MP_TEST_STORE_ID ||

        String(customerId) !== env.MP_TEST_BUYER_CLIENT_ID ||

        String(store?._id) !== String(storeId) ||

        store?.active !== true

    ) {

        throw unavailable();
    }

    try {

        validateEnvironment(env);

    } catch {

        throw unavailable();
    }

    const settings = readDeliverySettings(store);

    if (

        settings.provider !== "lalamove" ||

        settings.enabled !== false

    ) {

        throw unavailable();
    }

    return settings;
}

// =====================================
// ENDERECO SEM DADOS DESNECESSARIOS
// =====================================

function assertPaymentQuoteAllowed({

    env,

    connection,

    store,

    storeId,

    customerId

}) {

    if (

        env.NODE_ENV !== "development" ||

        env.APPROVAL_DATABASE !== DATABASE ||

        env.MONGODB_URI !== DATABASE_URI ||

        connection?.readyState !== 1 ||

        connection.name !== DATABASE ||

        connection.host !== "127.0.0.1" ||

        connection.db?.databaseName !== DATABASE ||

        env.PAYMENTS_V2_ENABLED !== "true" ||

        env.LALAMOVE_CHECKOUT_PAYMENT_ENABLED !== "true" ||

        env.LALAMOVE_CHECKOUT_PREVIEW_ENABLED !== "false" ||

        env.LALAMOVE_SANDBOX_DISPATCH_ENABLED !== "false" ||

        !/^[a-f0-9]{24}$/i.test(String(storeId)) ||

        !/^[a-f0-9]{24}$/i.test(String(customerId)) ||

        String(storeId) !== env.MP_TEST_STORE_ID ||

        String(customerId) !== env.MP_TEST_BUYER_CLIENT_ID ||

        String(store?._id) !== String(storeId) ||

        store?.active !== true ||

        !/^[A-Za-z0-9_-]{1,100}$/.test(
            env.LALAMOVE_PROVIDER_ACCOUNT || ""
        )

    ) {

        throw unavailable();
    }

    try {

        validateEnvironment(env);

    } catch {

        throw unavailable();
    }

    const settings = readDeliverySettings(store);

    if (

        settings.provider !== "lalamove" ||

        settings.enabled !== false

    ) {

        throw unavailable();
    }

    return settings;
}

function prepareAddress(address) {

    const required = [

        "street",

        "number",

        "city",

        "state",

        "zipCode"
    ];

    if (

        !address ||

        required.some(key =>

            typeof address[key] !== "string" ||

            !address[key].trim()

        )

    ) {

        throw unavailable();
    }

    const result = {};

    for (const key of required) {

        result[key] = address[key].trim();
    }

    result.neighborhood =

        typeof address.neighborhood === "string"

            ? address.neighborhood.trim()

            : "";

    if (

        !/^\d{8}$/.test(

            result.zipCode.replace(/\D/g, "")
        )

    ) {

        throw unavailable();
    }

    const formatted = [

        result.street + ", " + result.number,

        result.neighborhood,

        result.city,

        result.state,

        result.zipCode,

        "Brasil"

    ].filter(Boolean).join(", ");

    if (

        formatted.length > 500 ||

        /[\u0000-\u001f\u007f]/.test(formatted)

    ) {

        throw unavailable();
    }

    return {

        address: result,

        formatted
    };
}

// =====================================
// COORDENADAS VERIFICADAS NO BACKEND
// =====================================

function prepareCoordinates(result) {

    const coordinates =
        result?.coordinates || result;

    const rawLatitude =
        coordinates?.latitude ?? coordinates?.lat;

    const rawLongitude =
        coordinates?.longitude ??
        coordinates?.lng ??
        coordinates?.lon;

    if (

        !["number", "string"].includes(typeof rawLatitude) ||

        !["number", "string"].includes(typeof rawLongitude) ||

        !String(rawLatitude).trim() ||

        !String(rawLongitude).trim()

    ) {

        throw unavailable();
    }

    const lat = Number(rawLatitude);

    const lng = Number(rawLongitude);

    if (

        !Number.isFinite(lat) ||

        !Number.isFinite(lng) ||

        Math.abs(lat) > 90 ||

        Math.abs(lng) > 180 ||

        (lat === 0 && lng === 0)

    ) {

        throw unavailable();
    }

    return {

        lat: String(lat),

        lng: String(lng)
    };
}

// =====================================
// COTACAO RESTRITA A VISUALIZACAO
// =====================================

async function quoteLalamove({

    storeId,

    customerId,

    store,

    dropoffAddress,

    storeModel,

    connection,

    env = process.env,

    resolveCoordinates = resolveDeliveryCoordinates,

    getClient = () => createLalamoveClient({ env }),

    now = Date.now,

    paymentQuote = false

}) {

    const context = {

        env,

        connection,

        storeId,

        customerId
    };

    const assertAllowed = paymentQuote

        ? assertPaymentQuoteAllowed

        : assertPreviewAllowed;

    const previous = assertAllowed({

        ...context,

        store
    });

    const origin =
        prepareAddress(store.address);

    const destination =
        prepareAddress(dropoffAddress);

    async function confirmSettings() {

        const currentStore =
            await storeModel.findById(storeId);

        const current = assertAllowed({

            ...context,

            store: currentStore
        });

        if (

            current.revision !== previous.revision

        ) {

            throw unavailable();
        }

        // Endereco da unidade nao pode mudar
        // durante a cotacao.

        const currentOrigin =
            prepareAddress(currentStore.address);

        if (

            currentOrigin.formatted !== origin.formatted

        ) {

            throw unavailable();
        }
    }

    let quote;

    try {

        const pickupCoordinates =
            await resolveCoordinates({

                address: origin.address,

                env
            });

        const dropoffCoordinates =
            await resolveCoordinates({

                address: destination.address,

                env
            });

        const stops = [

            {

                address: origin.formatted,

                coordinates:
                    prepareCoordinates(pickupCoordinates)
            },

            {

                address: destination.formatted,

                coordinates:
                    prepareCoordinates(dropoffCoordinates)
            }
        ];

        await confirmSettings();

        quote = await getClient().createQuote({

            serviceType: "LALAGO",

            thermalBag: true,

            stops
        });

    } catch {

        throw unavailable();
    }

    const expiration =
        Date.parse(quote?.expiresAt);

    if (

        quote?.provider !== "lalamove" ||

        quote.environment !== "test" ||

        quote.serviceType !== "LALAGO" ||

        quote.thermalBag !== true ||

        quote.dispatchAllowed !== false ||

        quote.currency !== "BRL" ||

        !Number.isSafeInteger(quote.feeInCents) ||

        quote.feeInCents < 0 ||

        !Number.isFinite(expiration) ||

        expiration <= now() + 15000

    ) {

        throw unavailable();
    }

    await confirmSettings();

    if (expiration <= now() + 15000) {

        throw unavailable();
    }

    if (

        paymentQuote &&

        (

            typeof quote.quoteId !== "string" ||

            !/^[A-Za-z0-9_-]{1,200}$/.test(
                quote.quoteId
            ) ||

            quote.quoteId.startsWith("preview_") ||

            expiration <= now() + 60000

        )

    ) {

        throw unavailable();
    }

    // Nao expor cotacao externa, paradas,
    // credenciais ou dados de contratacao.

    return {

        provider: "lalamove",

        environment: "test",

        previewOnly: !paymentQuote,

        quoteId: paymentQuote

            ? quote.quoteId

            : "preview_" + randomUUID(),

        ...(paymentQuote

            ? {

                settingsRevision:
                    previous.revision
            }

            : {}),

        currency: "BRL",

        feeInCents: quote.feeInCents,

        durationMinutes: null,

        expiresAt: new Date(

            Math.min(

                expiration,

                now() + 300000
            )

        ).toISOString()
    };
}

// =====================================
// COTACAO INTERNA PARA CONTRATACAO
// =====================================

async function quoteLalamoveForDispatch({

    store,

    order,

    env = process.env,

    resolveCoordinates = resolveDeliveryCoordinates,

    getClient = () => createLalamoveClient({ env })

}) {

    validateEnvironment(env);

    if (

        env.NODE_ENV !== "development" ||

        env.APPROVAL_DATABASE !== DATABASE ||

        env.MONGODB_URI !== DATABASE_URI ||

        env.LALAMOVE_SANDBOX_DISPATCH_ENABLED !== "true" ||

        env.LALAMOVE_CHECKOUT_PREVIEW_ENABLED !== "false" ||

        String(store?._id) !== env.MP_TEST_STORE_ID ||

        String(order?.store) !== env.MP_TEST_STORE_ID ||

        String(order?._id) !== env.LALAMOVE_APPROVAL_ORDER_ID ||

        String(order?.client) !== env.MP_TEST_BUYER_CLIENT_ID ||

        order?.fulfillmentMethod !== "delivery" ||

        order?.paymentStatus !== "paid" ||

        order?.status !== "preparing" ||

        order?.stockReservation?.status !== "consumed"

    ) {

        throw unavailable();
    }

    const settings = readDeliverySettings(store);

    if (

        store.active !== true ||

        settings.provider !== "lalamove" ||

        settings.enabled !== false ||

        order.delivery?.provider !== "lalamove" ||

        order.delivery?.status !== "quoted"

    ) {

        throw unavailable();
    }

    const origin = prepareAddress(store.address);

    const destination =
        prepareAddress(order.customer?.address);

    try {

        const pickup = await resolveCoordinates({

            address: origin.address,

            env
        });

        const dropoff = await resolveCoordinates({

            address: destination.address,

            env
        });

        return await getClient().createQuote({

            serviceType: "LALAGO",

            thermalBag: true,

            stops: [

                {

                    address: origin.formatted,

                    coordinates:
                        prepareCoordinates(pickup)
                },

                {

                    address: destination.formatted,

                    coordinates:
                        prepareCoordinates(dropoff)
                }
            ]
        });

    } catch {

        throw unavailable();
    }
}

function quoteLalamoveCheckoutPreview(options) {

    return quoteLalamove({

        ...options,

        paymentQuote: false
    });
}

function quoteLalamoveForPayment(options) {

    return quoteLalamove({

        ...options,

        paymentQuote: true
    });
}

module.exports = {

    assertPaymentQuoteAllowed,

    quoteLalamoveForPayment,

    quoteLalamoveForDispatch,

    quoteLalamoveCheckoutPreview
};

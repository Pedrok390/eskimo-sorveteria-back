"use strict";

const { randomUUID } = require("node:crypto");

const {

    quoteLalamoveCheckoutPreview,

    quoteLalamoveForPayment,

    assertPaymentQuoteAllowed

} = require(
    "../lalamove/lalamoveCheckoutPreview"
);

const {

    deliveryError,

    readDeliverySettings

} = require("./deliverySettingsPolicy");

const {

    quoteForNewDelivery

} = require("./deliveryProvider");

const {

    validateDispatchEnvironment

} = require("../ifood/ifoodDispatchEnvironment");

const {

    createIfoodClient

} = require("../ifood/ifoodClient");

// Merchant SHP-v2 previamente aprovado.
// Nao utilizar merchant comercial.

const TEST_MERCHANT_ID =
    "75555c60-9ed3-466b-907f-d92962313af5";

const TEST_MERCHANT_NAME =
    "Teste - ESKIMO COMERC-SHP-v2";

// Coordenadas sinteticas utilizadas anteriormente.
// Nao correspondem ao endereco real do cliente.

const TEST_DESTINATION = Object.freeze({

    latitude: -9.813384,

    longitude: -67.948589
});

let cachedClient;

function getPreviewClient() {

    if (!cachedClient) {

        cachedClient = createIfoodClient();
    }

    return cachedClient;
}

function unavailable(message) {

    return deliveryError(

        message ||

            "Cotacao de teste do iFood indisponivel.",

        "DELIVERY_UNAVAILABLE",

        409
    );
}

function assertPreviewAllowed({

    env,

    connection,

    storeId,

    customerId,

    store

}) {

    if (

        env.IFOOD_CHECKOUT_PREVIEW_ENABLED !== "true" ||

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

        validateDispatchEnvironment(
            connection,
            env
        );

    } catch {

        throw unavailable(
            "Cotacao iFood restrita ao ambiente de aprovacao."
        );
    }

    const settings = readDeliverySettings(store);

    // A configuracao comercial permanece desligada.
    // Somente a visualizacao experimental e permitida.

    if (

        settings.provider !== "ifood" ||

        settings.enabled !== false

    ) {

        throw unavailable();
    }

    return settings;
}

async function quoteForCheckoutPreview({

    storeId,

    customerId,

    dropoffAddress,

    env = process.env,

    storeModel = require("../../models/stores"),

    connection = require("mongoose").connection,

    getClient = getPreviewClient,

    quoteStandard = quoteForNewDelivery,

    quoteLalamove = quoteLalamoveCheckoutPreview,

    quotePayment = quoteLalamoveForPayment,

    now = Date.now

}) {

    const store =
        await storeModel.findById(storeId);

    const settings =
        readDeliverySettings(store);

    if (

        env.LALAMOVE_CHECKOUT_PAYMENT_ENABLED === "true" &&

        (

            settings.provider === "lalamove" ||

            String(storeId) === env.MP_TEST_STORE_ID

        )

    ) {

        const context = {

            storeId,

            customerId,

            store,

            dropoffAddress,

            env,

            connection,

            storeModel,

            now
        };

        assertPaymentQuoteAllowed(context);

        const quote =
            await quotePayment(context);

        if (

            quote.provider !== "lalamove" ||

            quote.environment !== "test" ||

            quote.previewOnly !== false ||

            quote.currency !== "BRL" ||

            !Number.isSafeInteger(quote.feeInCents) ||

            quote.feeInCents < 0 ||

            new Date(quote.expiresAt).getTime() <= now()

        ) {

            throw deliveryError(
                "Cotacao de homologacao invalida."
            );
        }

        // A cotacao externa permanece no backend.
        // O navegador recebe somente a apresentacao.

        return {

            provider: "lalamove",

            environment: "test",

            previewOnly: false,

            quoteId: "display_" + randomUUID(),

            currency: "BRL",

            feeInCents: quote.feeInCents,

            durationMinutes:
                quote.durationMinutes,

            expiresAt:
                quote.expiresAt
        };
    }

    if (settings.provider === "lalamove") {

        return quoteLalamove({

            storeId,

            customerId,

            store,

            dropoffAddress,

            env,

            storeModel,

            connection,

            now
        });
    }

    // Preservar o fluxo existente da Uber.

    if (settings.provider !== "ifood") {

        return quoteStandard({

            storeId,

            dropoffAddress,

            storeModel
        });
    }

    const previous = assertPreviewAllowed({

        env,

        connection,

        storeId,

        customerId,

        store
    });

    const client = getClient();

    const merchant = await client.getMerchant(
        TEST_MERCHANT_ID
    );

    if (

        merchant?.id !== TEST_MERCHANT_ID ||

        merchant.name !== TEST_MERCHANT_NAME ||

        merchant.status !== "DISABLED"

    ) {

        throw unavailable(
            "Merchant de teste nao confirmado."
        );
    }

    // Nenhum endereco, telefone, CPF ou nome
    // do cliente sera enviado ao iFood.

    const quote = await client.createQuote({

        merchantId: TEST_MERCHANT_ID,

        ...TEST_DESTINATION
    });

    const expiration = Date.parse(
        quote?.expiresAt
    );

    if (

        quote?.provider !== "ifood" ||

        quote.environment !== "test" ||

        quote.merchantId !== TEST_MERCHANT_ID ||

        quote.currency !== "BRL" ||

        !Number.isSafeInteger(quote.feeInCents) ||

        quote.feeInCents < 0 ||

        !Number.isFinite(expiration) ||

        expiration <= now() + 15000 ||

        quote.coordinates?.latitude !==
            TEST_DESTINATION.latitude ||

        quote.coordinates?.longitude !==
            TEST_DESTINATION.longitude

    ) {

        throw unavailable(
            "Cotacao experimental invalida."
        );
    }

    const currentStore =
        await storeModel.findById(storeId);

    const current = assertPreviewAllowed({

        env,

        connection,

        storeId,

        customerId,

        store: currentStore
    });

    if (current.revision !== previous.revision) {

        throw unavailable(
            "Configuracao logistica alterada."
        );
    }

    // Nao devolver um identificador utilizavel
    // para contratacao externa.

    return {

        provider: "ifood",

        environment: "test",

        previewOnly: true,

        quoteId: "preview_" + randomUUID(),

        currency: "BRL",

        feeInCents: quote.feeInCents,

        durationMinutes:
            quote.durationMinutes,

        expiresAt: new Date(

            Math.min(
                expiration,
                now() + 300000
            )

        ).toISOString()
    };
}

module.exports = {

    quoteForCheckoutPreview
};

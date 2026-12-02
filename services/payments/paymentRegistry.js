
const PAYMENT_PROVIDERS = Object.freeze({

    mercado_pago: {
        processingMode: "integrated",

        channels: {
            online: ["pix"],
            store: []
        }
    },

    manual: {
        processingMode: "manual",

        channels: {
            online: [],
            store: [
                "pix",
                "credit",
                "debit",
                "cash",
                "voucher"
            ]
        }
    }

});

function getPaymentConfiguration({
    provider,
    channel,
    method,
    storeId,
    environment
}) {

    if (environment !== "test") {
        throw Object.assign(
            new Error("Ambiente indisponível"),
            { statusCode: 409 }
        );
    }

    if (!Object.hasOwn(PAYMENT_PROVIDERS, provider)) {
        throw Object.assign(
            new Error("Provedor inválido"),
            { statusCode: 400 }
        );
    }

    const configuration = PAYMENT_PROVIDERS[provider];

    const methods = Object.hasOwn(
        configuration.channels,
        channel
    )
        ? configuration.channels[channel]
        : [];

    if (!methods.includes(method)) {
        throw Object.assign(
            new Error("Forma de pagamento indisponível"),
            { statusCode: 400 }
        );
    }

    let merchantAccount;

    if (provider === "manual") {

        merchantAccount = `store:${storeId}`;

    } else {

        if (
            !process.env.MP_TEST_STORE_ID ||
            String(storeId) !== process.env.MP_TEST_STORE_ID ||
            !process.env.MP_TEST_MERCHANT_ACCOUNT
        ) {
            throw Object.assign(
                new Error(
                    "Mercado Pago não configurado para esta loja"
                ),
                { statusCode: 409 }
            );
        }

        merchantAccount =
            process.env.MP_TEST_MERCHANT_ACCOUNT;
    }

    return {
        provider,
        processingMode: configuration.processingMode,
        merchantAccount,
        environment
    };
}

module.exports = {
    PAYMENT_PROVIDERS,
    getPaymentConfiguration
};

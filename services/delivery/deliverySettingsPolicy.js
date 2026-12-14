"use strict";

const PROVIDERS = Object.freeze([
    "uber_direct",
    "ifood",
    "lalamove"
]);

function deliveryError(
    message,
    code = "DELIVERY_UNAVAILABLE",
    statusCode = 409
) {

    return Object.assign(

        new Error(message),

        {
            code,
            statusCode
        }
    );
}

function readDeliverySettings(store) {

    const raw = store?.deliverySettings;

    const settings = raw === undefined

        ? {
            provider: "uber_direct",
            enabled: true,
            revision: 0
        }

        : {
            provider: raw?.provider,
            enabled: raw?.enabled,
            revision: raw?.revision
        };

    if (

        !PROVIDERS.includes(settings.provider) ||

        typeof settings.enabled !== "boolean" ||

        !Number.isSafeInteger(settings.revision) ||

        settings.revision < 0

    ) {

        throw deliveryError(
            "Configuracao de entrega indisponivel."
        );
    }

    return settings;
}

function validateDeliverySettingsInput(input) {

    const keys = [
        "provider",
        "enabled",
        "revision"
    ];

    if (

        !input ||

        typeof input !== "object" ||

        Array.isArray(input) ||

        Object.keys(input).length !== keys.length ||

        keys.some(key => !Object.hasOwn(input, key)) ||

        !PROVIDERS.includes(input.provider) ||

        typeof input.enabled !== "boolean" ||

        !Number.isSafeInteger(input.revision) ||

        input.revision < 0 ||

        input.revision >= Number.MAX_SAFE_INTEGER

    ) {

        throw deliveryError(

            "Configuracao logistica invalida.",

            "DELIVERY_SETTINGS_INVALID",

            400
        );
    }

    if (

        input.provider === "ifood" &&

        input.enabled

    ) {

        throw deliveryError(

            "O iFood ainda nao esta liberado para operacao comercial.",

            "IFOOD_ACTIVATION_PENDING"
        );
    }


    if (

        input.provider === "lalamove" &&

        input.enabled

    ) {

        throw deliveryError(

            "A Lalamove ainda nao esta liberada para operacao comercial.",

            "LALAMOVE_ACTIVATION_PENDING"
        );
    }

    return {

        provider: input.provider,

        enabled: input.enabled,

        revision: input.revision
    };
}

function describeDeliverySettings(store) {

    const settings = readDeliverySettings(store);

    return {

        ...settings,

        storeId: String(store._id),

        integrationStatus:

            settings.provider !== "uber_direct"

                ? "pending_activation"

                : "existing_integration",

        effectiveEnabled:

            store.active === true &&

            settings.enabled &&

            settings.provider === "uber_direct"
    };
}

function assertNewDeliveryAllowed(store) {

    if (store?.active !== true) {

        throw deliveryError(
            "Loja indisponivel para entregas."
        );
    }

    const settings = readDeliverySettings(store);

    if (!settings.enabled) {

        throw deliveryError(

            "Novas entregas estao temporariamente indisponiveis. " +

            "Seu carrinho sera preservado."
        );
    }

    if (settings.provider !== "uber_direct") {

        throw deliveryError(

            "Prestador de entrega ainda indisponivel."
        );
    }

    return settings;
}

module.exports = {

    PROVIDERS,

    deliveryError,

    readDeliverySettings,

    validateDeliverySettingsInput,

    describeDeliverySettings,

    assertNewDeliveryAllowed
};

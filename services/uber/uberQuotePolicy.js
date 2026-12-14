"use strict";

function quoteError(message, statusCode = 502, code = "UBER_QUOTE_INVALID") {

    return Object.assign(
        new Error(message),
        {
            statusCode,
            code
        }
    );
}

// =====================================
// VALIDAR CONTA DE TESTE
// =====================================

function validateUberQuoteEnvironment(env = process.env) {

    const customerId = env.UBER_CUSTOMER_ID;

    if (

        env.UBER_ENV !== "sandbox" ||

        typeof customerId !== "string" ||

        !customerId.trim() ||

        customerId !== env.UBER_TEST_CUSTOMER_ID ||

        !env.UBER_CLIENT_ID ||

        !env.UBER_CLIENT_SECRET

    ) {

        throw quoteError(

            "Ambiente de cotacao Uber nao autorizado.",

            503,

            "UBER_QUOTE_ENVIRONMENT_INVALID"
        );
    }

    return customerId;
}

// =====================================
// NORMALIZAR ENDERECO
// =====================================

function addressText(value, required = false) {

    if (value === undefined || value === null) {

        value = "";
    }

    if (

        typeof value !== "string" ||

        /[\u0000-\u001f\u007f]/.test(value)

    ) {

        throw quoteError(
            "Endereco invalido.",
            400,
            "UBER_ADDRESS_INVALID"
        );
    }

    const result = value
        .trim()
        .replace(/\s+/g, " ");

    if (

        result.length > 250 ||

        (required && !result)

    ) {

        throw quoteError(
            "Endereco incompleto ou invalido.",
            400,
            "UBER_ADDRESS_INVALID"
        );
    }

    return result;
}

function normalizeUberAddress(address) {

    const street = addressText(
        address?.street,
        true
    );

    const number = addressText(
        address?.number,
        true
    );

    const city = addressText(
        address?.city,
        true
    );

    const state = addressText(
        address?.state,
        true
    );

    const zipCode = addressText(
        address?.zipCode,
        true
    );

    if (!/^\d{5}-?\d{3}$/.test(zipCode)) {

        throw quoteError(
            "CEP invalido para entrega.",
            400,
            "UBER_ADDRESS_INVALID"
        );
    }

    const complement = addressText(
        address?.complement
    );

    const neighborhood = addressText(
        address?.neighborhood
    );

    return {

        street_address: [

            street + ", " + number,

            [
                complement,
                neighborhood
            ].filter(Boolean).join(" - ")
        ],

        city,

        state,

        zip_code: zipCode.replace(/\D/g, ""),

        country: "BR"
    };
}

// =====================================
// VALIDAR RESPOSTA DA UBER
// =====================================

function normalizeUberQuote(data, now = Date.now()) {

    if (!data || typeof data !== "object") {

        throw quoteError(
            "Resposta de cotacao invalida."
        );
    }

    const currencies = [

        data.currency,

        data.currency_type

    ].filter(value =>
        value !== undefined &&
        value !== null &&
        value !== ""
    );

    const expiresAt = Date.parse(data.expires);

    if (

        typeof data.id !== "string" ||

        !/^dqt_[a-zA-Z0-9_-]+$/.test(data.id) ||

        data.id.length > 200 ||

        !Number.isSafeInteger(data.fee) ||

        data.fee < 0 ||

        currencies.length === 0 ||

        currencies.some(value =>

            typeof value !== "string" ||

            value.toUpperCase() !== "BRL"
        ) ||

        !Number.isFinite(expiresAt) ||

        expiresAt <= now

    ) {

        throw quoteError(
            "Resposta de cotacao invalida."
        );
    }

    // O endpoint de cotacao pode nao informar
    // live_mode. Se informar true, bloquear.

    if (data.live_mode === true) {

        throw quoteError(
            "Cotacao incompativel com o ambiente de teste."
        );
    }

    function duration(value) {

        return Number.isFinite(value) && value >= 0

            ? value

            : null;
    }

    return {

        quoteId: data.id,

        feeInCents: data.fee,

        currency: "BRL",

        durationMinutes:
            duration(data.duration),

        pickupDurationMinutes:
            duration(data.pickup_duration),

        expiresAt:
            new Date(expiresAt).toISOString()
    };
}

module.exports = {

    quoteError,

    validateUberQuoteEnvironment,

    normalizeUberAddress,

    normalizeUberQuote
};

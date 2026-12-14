"use strict";

const TEST_MERCHANTS = Object.freeze([

    "75555c60-9ed3-466b-907f-d92962313af5",

    "7773b3c2-c3c6-4ba2-9f64-0b565a78e748"
]);

const UUID_PATTERN =
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function ifoodError(
    code,
    statusCode = 502,
    providerStatus = null
) {

    return Object.assign(
        new Error(code),
        {
            code,
            statusCode,
            providerStatus
        }
    );
}

function validateIfoodEnvironment(env = process.env) {

    if (

        env.IFOOD_ENV !== "sandbox" ||

        env.IFOOD_DELIVERY_TEST_ENABLED !== "false" ||

        typeof env.IFOOD_CLIENT_ID !== "string" ||

        !env.IFOOD_CLIENT_ID.trim() ||

        typeof env.IFOOD_CLIENT_SECRET !== "string" ||

        !env.IFOOD_CLIENT_SECRET.trim()

    ) {

        throw ifoodError(
            "IFOOD_ENVIRONMENT_INVALID",
            503
        );
    }

    return {

        clientId:
            env.IFOOD_CLIENT_ID.trim(),

        clientSecret:
            env.IFOOD_CLIENT_SECRET.trim()
    };
}

function validateMerchantId(merchantId) {

    if (

        typeof merchantId !== "string" ||

        !UUID_PATTERN.test(merchantId) ||

        !TEST_MERCHANTS.includes(
            merchantId.toLowerCase()
        )

    ) {

        throw ifoodError(
            "IFOOD_MERCHANT_NOT_AUTHORIZED",
            403
        );
    }

    return merchantId.toLowerCase();
}

function validateCoordinates(latitude, longitude) {

    if (

        typeof latitude !== "number" ||

        typeof longitude !== "number" ||

        !Number.isFinite(latitude) ||

        !Number.isFinite(longitude) ||

        latitude < -90 ||

        latitude > 90 ||

        longitude < -180 ||

        longitude > 180 ||

        (latitude === 0 && longitude === 0)

    ) {

        throw ifoodError(
            "IFOOD_COORDINATES_INVALID",
            400
        );
    }

    return {
        latitude,
        longitude
    };
}

function toCents(value) {

    if (

        typeof value !== "number" ||

        !Number.isFinite(value) ||

        value < 0

    ) {

        throw ifoodError(
            "IFOOD_AMOUNT_INVALID"
        );
    }

    const cents = Math.round(value * 100);

    if (

        !Number.isSafeInteger(cents) ||

        Math.abs(value * 100 - cents) > 0.000001

    ) {

        throw ifoodError(
            "IFOOD_AMOUNT_INVALID"
        );
    }

    return cents;
}

function validInteger(value) {

    return Number.isSafeInteger(value) &&
        value >= 0;
}

function normalizeIfoodQuote(
    data,
    now = Date.now()
) {

    if (

        !data ||

        typeof data.id !== "string" ||

        !UUID_PATTERN.test(data.id)

    ) {

        throw ifoodError(
            "IFOOD_QUOTE_INVALID"
        );
    }

    const expiresAt =
        Date.parse(data.expirationAt);

    if (

        !Number.isFinite(expiresAt) ||

        expiresAt <= now

    ) {

        throw ifoodError(
            "IFOOD_QUOTE_EXPIRED"
        );
    }

    const gross =
        toCents(data.quote?.grossValue);

    const discount =
        toCents(data.quote?.discount);

    const surcharge =
        toCents(data.quote?.raise);

    const net =
        toCents(data.quote?.netValue);

    if (

        gross - discount + surcharge !== net

    ) {

        throw ifoodError(
            "IFOOD_QUOTE_AMOUNT_MISMATCH"
        );
    }

    const minimum =
        data.deliveryTime?.min;

    const maximum =
        data.deliveryTime?.max;

    if (

        !validInteger(data.distance) ||

        !validInteger(data.preparationTime) ||

        !validInteger(minimum) ||

        !validInteger(maximum) ||

        maximum < minimum

    ) {

        throw ifoodError(
            "IFOOD_QUOTE_ESTIMATE_INVALID"
        );
    }

    return {

        provider: "ifood",

        environment: "test",

        quoteId: data.id,

        currency: "BRL",

        feeInCents: net,

        grossFeeInCents: gross,

        discountInCents: discount,

        surchargeInCents: surcharge,

        distanceMeters: data.distance,

        preparationSeconds:
            data.preparationTime,

        deliveryTimeMinSeconds:
            minimum,

        deliveryTimeMaxSeconds:
            maximum,

        durationMinutes:
            Math.ceil(maximum / 60),

        expiresAt:
            new Date(expiresAt).toISOString()
    };
}

module.exports = {

    TEST_MERCHANTS,

    ifoodError,

    validateIfoodEnvironment,

    validateMerchantId,

    validateCoordinates,

    normalizeIfoodQuote,

    toCents
};

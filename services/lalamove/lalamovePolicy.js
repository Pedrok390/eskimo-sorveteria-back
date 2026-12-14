"use strict";

const BASE_URL =
    "https://rest.sandbox.lalamove.com";

const MARKET = "BR";

const THERMAL_BAG =
    "THERMAL_BAG_1";

const SERVICE_TYPES = Object.freeze([
    "LALAGO",
    "LALAPRO"
]);

function lalamoveError(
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

function validateEnvironment(
    env = process.env
) {

    if (
        env.LALAMOVE_ENV !== "sandbox" ||
        env.LALAMOVE_DELIVERY_ENABLED !== "false" ||
        typeof env.LALAMOVE_API_KEY !== "string" ||
        !/^pk_test[^:\s]+$/.test(
            env.LALAMOVE_API_KEY
        ) ||
        typeof env.LALAMOVE_API_SECRET !== "string" ||
        !/^sk_test[^:\s]+$/.test(
            env.LALAMOVE_API_SECRET
        )
    ) {

        throw lalamoveError(
            "LALAMOVE_ENVIRONMENT_INVALID",
            503
        );
    }

    return {

        apiKey:
            env.LALAMOVE_API_KEY,

        apiSecret:
            env.LALAMOVE_API_SECRET
    };
}

function toCents(value) {

    if (
        !["string", "number"].includes(
            typeof value
        ) ||
        !/^\d+(?:\.\d{1,2})?$/.test(
            String(value)
        )
    ) {

        throw lalamoveError(
            "LALAMOVE_AMOUNT_INVALID"
        );
    }

    const cents =
        Math.round(Number(value) * 100);

    if (
        !Number.isSafeInteger(cents) ||
        cents < 0
    ) {

        throw lalamoveError(
            "LALAMOVE_AMOUNT_INVALID"
        );
    }

    return cents;
}

function normalizeStop(stop) {

    const latitude =
        stop?.coordinates?.lat;

    const longitude =
        stop?.coordinates?.lng;

    if (
        !["number", "string"].includes(
            typeof latitude
        ) ||
        !["number", "string"].includes(
            typeof longitude
        ) ||
        !String(latitude).trim() ||
        !String(longitude).trim()
    ) {

        throw lalamoveError(
            "LALAMOVE_COORDINATES_INVALID",
            400
        );
    }

    const lat = Number(latitude);
    const lng = Number(longitude);

    if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lng) ||
        lat < -90 ||
        lat > 90 ||
        lng < -180 ||
        lng > 180 ||
        (lat === 0 && lng === 0)
    ) {

        throw lalamoveError(
            "LALAMOVE_COORDINATES_INVALID",
            400
        );
    }

    if (
        typeof stop.address !== "string" ||
        !stop.address.trim() ||
        stop.address.length > 500 ||
        /[\u0000-\u001f\u007f]/.test(
            stop.address
        )
    ) {

        throw lalamoveError(
            "LALAMOVE_ADDRESS_INVALID",
            400
        );
    }

    return {

        coordinates: {

            lat: String(lat),

            lng: String(lng)
        },

        address: stop.address.trim()
    };
}

function prepareQuote({
    serviceType = "LALAGO",
    thermalBag = true,
    stops
}) {

    if (
        !SERVICE_TYPES.includes(
            serviceType
        ) ||
        typeof thermalBag !== "boolean" ||
        !Array.isArray(stops) ||
        stops.length !== 2
    ) {

        throw lalamoveError(
            "LALAMOVE_QUOTE_INPUT_INVALID",
            400
        );
    }

    return {

        data: {

            serviceType,

            specialRequests:
                thermalBag
                    ? [THERMAL_BAG]
                    : [],

            language: "pt_BR",

            stops: stops.map(
                normalizeStop
            )
        }
    };
}


function validateQuoteCoordinates(
    requestedStops,
    returnedStops
) {

    if (
        !Array.isArray(requestedStops) ||
        requestedStops.length !== 2 ||
        !Array.isArray(returnedStops) ||
        returnedStops.length !== 2
    ) {

        throw lalamoveError(
            "LALAMOVE_QUOTE_STOPS_INVALID"
        );
    }

    function coordinate(value, limit) {

        if (
            !["string", "number"].includes(
                typeof value
            ) ||
            !String(value).trim()
        ) {

            throw lalamoveError(
                "LALAMOVE_QUOTE_COORDINATES_INVALID"
            );
        }

        const number = Number(value);

        if (
            !Number.isFinite(number) ||
            Math.abs(number) > limit
        ) {

            throw lalamoveError(
                "LALAMOVE_QUOTE_COORDINATES_INVALID"
            );
        }

        return number;
    }

    function radians(value) {

        return value * Math.PI / 180;
    }

    for (let index = 0; index < 2; index++) {

        const first =
            requestedStops[index]?.coordinates;

        const second =
            returnedStops[index]?.coordinates;

        const lat1 =
            coordinate(first?.lat, 90);

        const lng1 =
            coordinate(first?.lng, 180);

        const lat2 =
            coordinate(second?.lat, 90);

        const lng2 =
            coordinate(second?.lng, 180);

        const a =

            Math.sin(
                radians(lat2 - lat1) / 2
            ) ** 2 +

            Math.cos(radians(lat1)) *

            Math.cos(radians(lat2)) *

            Math.sin(
                radians(lng2 - lng1) / 2
            ) ** 2;

        const distance =

            6371000 * 2 * Math.atan2(

                Math.sqrt(Math.min(1, a)),

                Math.sqrt(Math.max(0, 1 - a))
            );

        if (distance > 30) {

            throw lalamoveError(
                "LALAMOVE_QUOTE_COORDINATES_MISMATCH"
            );
        }
    }
}

function normalizeQuote(
    result,
    requested,
    now = Date.now()
) {

    const expiresAt =
        Date.parse(result?.expiresAt);

    if (
        typeof result?.quotationId !== "string" ||
        !result.quotationId.trim() ||
        result.quotationId.length > 200 ||
        result.serviceType !==
            requested.serviceType ||
        result.priceBreakdown?.currency !== "BRL" ||
        !Number.isFinite(expiresAt) ||
        expiresAt <= now ||
        !Array.isArray(result.stops) ||
        result.stops.length !== 2
    ) {

        throw lalamoveError(
            "LALAMOVE_QUOTE_INVALID"
        );
    }

    const extras =
        result.specialRequests || [];

    if (
        !Array.isArray(extras) ||
        extras.length !==
            requested.specialRequests.length ||
        !requested.specialRequests.every(
            item => extras.includes(item)
        )
    ) {

        throw lalamoveError(
            "LALAMOVE_SPECIAL_REQUEST_MISMATCH"
        );
    }

    const rawDistance =
        result.distance?.value;

    if (
        result.distance?.unit !== "m" ||
        !["string", "number"].includes(
            typeof rawDistance
        ) ||
        !String(rawDistance).trim() ||
        !Number.isFinite(Number(rawDistance)) ||
        Number(rawDistance) < 0
    ) {

        throw lalamoveError(
            "LALAMOVE_DISTANCE_INVALID"
        );
    }

    validateQuoteCoordinates(
        requested.stops,
        result.stops
    );

    const stopIds = result.stops.map(
        stop => stop?.stopId
    );

    if (
        stopIds.some(
            id =>
                typeof id !== "string" ||
                !id.trim()
        ) ||
        new Set(stopIds).size !== 2
    ) {

        throw lalamoveError(
            "LALAMOVE_STOP_ID_INVALID"
        );
    }

    return {

        provider: "lalamove",

        environment: "test",

        quoteId: result.quotationId,

        currency: "BRL",

        feeInCents: toCents(
            result.priceBreakdown.total
        ),

        distanceMeters:
            Number(rawDistance),

        durationMinutes: null,

        serviceType:
            result.serviceType,

        thermalBag:
            extras.includes(THERMAL_BAG),

        stopIds,

        expiresAt:
            new Date(expiresAt).toISOString(),

        dispatchAllowed: false
    };
}

module.exports = {

    BASE_URL,

    MARKET,

    THERMAL_BAG,

    SERVICE_TYPES,

    lalamoveError,

    validateEnvironment,

    prepareQuote,

    normalizeQuote,

    toCents
};

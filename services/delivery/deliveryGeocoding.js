"use strict";

const STATES = Object.freeze({

    AC: "Acre",
    AL: "Alagoas",
    AP: "Amapa",
    AM: "Amazonas",
    BA: "Bahia",
    CE: "Ceara",
    DF: "Distrito Federal",
    ES: "Espirito Santo",
    GO: "Goias",
    MA: "Maranhao",
    MT: "Mato Grosso",
    MS: "Mato Grosso do Sul",
    MG: "Minas Gerais",
    PA: "Para",
    PB: "Paraiba",
    PR: "Parana",
    PE: "Pernambuco",
    PI: "Piaui",
    RJ: "Rio de Janeiro",
    RN: "Rio Grande do Norte",
    RS: "Rio Grande do Sul",
    RO: "Rondonia",
    RR: "Roraima",
    SC: "Santa Catarina",
    SP: "Sao Paulo",
    SE: "Sergipe",
    TO: "Tocantins"
});

function geocodingError(code, statusCode = 409) {

    return Object.assign(

        new Error(
            "Nao foi possivel validar a localizacao da entrega."
        ),

        { code, statusCode }
    );
}

function canonical(value) {

    return typeof value === "string"

        ? value.normalize("NFD")

            .replace(/[\u0300-\u036f]/g, "")

            .toLowerCase()

            .trim()

            .replace(/\s+/g, " ")

        : "";
}

function requiredText(value, max) {

    if (

        typeof value !== "string" ||

        !value.trim() ||

        value.length > max ||

        /[\u0000-\u001f\u007f]/.test(value)

    ) {

        throw geocodingError(
            "DELIVERY_ADDRESS_INVALID",
            400
        );
    }

    return value.trim();
}

function normalizeAddress(address) {

    const state =
        requiredText(address?.state, 2)
            .toUpperCase();

    const zipCode =
        requiredText(address?.zipCode, 9);

    const number =
        requiredText(address?.number, 30);

    if (

        !Object.hasOwn(STATES, state) ||

        !/^\d{5}-?\d{3}$/.test(zipCode) ||

        !/\d/.test(number)

    ) {

        throw geocodingError(
            "DELIVERY_ADDRESS_INVALID",
            400
        );
    }

    return {

        street:
            requiredText(address.street, 150),

        number,

        city:
            requiredText(address.city, 100),

        state,

        zipCode:
            zipCode.replace("-", "")
    };
}

function validCoordinates(latitude, longitude) {

    return (

        typeof latitude === "number" &&

        Number.isFinite(latitude) &&

        latitude >= -90 &&

        latitude <= 90 &&

        typeof longitude === "number" &&

        Number.isFinite(longitude) &&

        longitude >= -180 &&

        longitude <= 180 &&

        !(latitude === 0 && longitude === 0)
    );
}

function normalizeGeocodingResult(data, address) {

    if (!Array.isArray(data?.results)) {

        throw geocodingError(
            "GEOCODING_RESPONSE_INVALID",
            502
        );
    }

    const expected = normalizeAddress(address);

    const matched = data.results.filter(result => {

        const stateCode = String(
            result?.state_code || ""
        ).toUpperCase().replace(/^BR-/, "");

        const stateMatches =

            stateCode === expected.state ||

            (

                !stateCode &&

                canonical(result?.state) ===

                    canonical(STATES[expected.state])
            );

        return (

            result?.country_code === "br" &&

            stateMatches &&

            result.result_type === "building" &&

            typeof result.rank?.confidence === "number" &&

            result.rank.confidence >= 0.8 &&

            result.rank.confidence <= 1 &&

            canonical(result.street) ===
                canonical(expected.street) &&

            canonical(result.housenumber) ===
                canonical(expected.number) &&

            canonical(result.city || result.municipality) ===
                canonical(expected.city) &&

            String(result.postcode || "")
                .replace(/\D/g, "") === expected.zipCode &&

            validCoordinates(
                result.lat,
                result.lon
            )
        );
    });

    if (matched.length === 0) {

        throw geocodingError(
            "DELIVERY_ADDRESS_NOT_PRECISE"
        );
    }

    const unique = new Map();

    for (const result of matched) {

        unique.set(

            result.lat + ":" + result.lon,

            result
        );
    }

    if (unique.size !== 1) {

        throw geocodingError(
            "DELIVERY_ADDRESS_AMBIGUOUS"
        );
    }

    const result = unique.values().next().value;

    return {

        latitude: result.lat,

        longitude: result.lon,

        source: "geoapify",

        confidence: result.rank.confidence,

        verifiedAt: new Date().toISOString()
    };
}

async function resolveDeliveryCoordinates({

    address,

    env = process.env,

    fetchImpl = globalThis.fetch

}) {

    const normalized = normalizeAddress(address);

    const apiKey = env.GEOAPIFY_API_KEY;

    if (

        typeof apiKey !== "string" ||

        !apiKey.trim()

    ) {

        throw geocodingError(
            "GEOCODING_NOT_CONFIGURED",
            503
        );
    }

    // Usar os dados do endereco salvo no servidor.
    // Nunca utilizar coordenadas do navegador.

    const params = new URLSearchParams({

        street: normalized.street,

        housenumber: normalized.number,

        city: normalized.city,

        state: STATES[normalized.state],

        postcode: normalized.zipCode,

        country: "Brazil",

        filter: "countrycode:br",

        lang: "pt",

        format: "json",

        limit: "5",

        apiKey
    });

    let data;

    try {

        const response = await fetchImpl(

            "https://api.geoapify.com/v1/geocode/search?" +

                params.toString(),

            {

                method: "GET",

                redirect: "error",

                signal: AbortSignal.timeout(8000)
            }
        );

        if (!response.ok) {

            throw new Error(
                "Geocoding unavailable"
            );
        }

        data = await response.json();

    } catch {

        // Nao registrar URL, chave ou endereco.

        throw geocodingError(
            "GEOCODING_PROVIDER_UNAVAILABLE",
            502
        );
    }

    return normalizeGeocodingResult(

        data,

        normalized
    );
}

module.exports = {

    normalizeAddress,

    normalizeGeocodingResult,

    resolveDeliveryCoordinates,

    validCoordinates
};

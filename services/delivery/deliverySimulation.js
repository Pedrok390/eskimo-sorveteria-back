"use strict";

const { validateCoordinates } =
    require("../ifood/ifoodPolicy");

const EARTH_RADIUS_KM = 6371.0088;

const TEST_ORIGIN = Object.freeze({
    latitude: -9.822384,
    longitude: -67.948589
});

const SIMULATION_DISTANCES = Object.freeze([
    0.5,
    1,
    2,
    3,
    4,
    5,
    7,
    10
]);

function radians(value) {
    return value * Math.PI / 180;
}

function degrees(value) {
    return value * 180 / Math.PI;
}

function distanceKm(origin, destination) {

    const a = validateCoordinates(
        origin.latitude,
        origin.longitude
    );

    const b = validateCoordinates(
        destination.latitude,
        destination.longitude
    );

    const lat1 = radians(a.latitude);
    const lat2 = radians(b.latitude);

    const deltaLatitude =
        radians(b.latitude - a.latitude);

    const deltaLongitude =
        radians(b.longitude - a.longitude);

    const value =
        Math.sin(deltaLatitude / 2) ** 2 +
        Math.cos(lat1) *
        Math.cos(lat2) *
        Math.sin(deltaLongitude / 2) ** 2;

    return EARTH_RADIUS_KM * 2 *
        Math.asin(Math.sqrt(
            Math.min(1, Math.max(0, value))
        ));
}

function createSyntheticDestination(
    kilometers,
    bearing = 0
) {

    if (
        !Number.isFinite(kilometers) ||
        kilometers <= 0 ||
        kilometers > 10 ||
        !Number.isFinite(bearing) ||
        bearing < 0 ||
        bearing >= 360
    ) {
        throw new Error(
            "Distancia de simulacao invalida"
        );
    }

    const angularDistance =
        kilometers / EARTH_RADIUS_KM;

    const latitude =
        radians(TEST_ORIGIN.latitude);

    const longitude =
        radians(TEST_ORIGIN.longitude);

    const direction = radians(bearing);

    const destinationLatitude = Math.asin(
        Math.sin(latitude) *
        Math.cos(angularDistance) +
        Math.cos(latitude) *
        Math.sin(angularDistance) *
        Math.cos(direction)
    );

    const destinationLongitude =
        longitude + Math.atan2(
            Math.sin(direction) *
            Math.sin(angularDistance) *
            Math.cos(latitude),

            Math.cos(angularDistance) -
            Math.sin(latitude) *
            Math.sin(destinationLatitude)
        );

    return validateCoordinates(
        degrees(destinationLatitude),
        degrees(destinationLongitude)
    );
}

function summarizeQuote(quote) {

    if (
        quote?.currency !== "BRL" ||
        !Number.isSafeInteger(quote.feeInCents) ||
        quote.feeInCents < 0
    ) {
        throw new Error("Cotacao invalida");
    }

    return {
        feeInCents: quote.feeInCents,
        distanceMeters:
            Number.isSafeInteger(quote.distanceMeters) &&
            quote.distanceMeters >= 0
                ? quote.distanceMeters
                : null,
        durationMinutes:
            Number.isFinite(quote.durationMinutes) &&
            quote.durationMinutes >= 0
                ? quote.durationMinutes
                : null
    };
}

module.exports = {
    TEST_ORIGIN,
    SIMULATION_DISTANCES,
    distanceKm,
    createSyntheticDestination,
    summarizeQuote
};

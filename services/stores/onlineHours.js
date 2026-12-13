
"use strict";

const TIME_ZONE = "America/Sao_Paulo";

const WEEKDAYS = {
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
    Sun: 7
};

const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
});

function fail(code) {
    throw Object.assign(
        new Error(code),
        { code }
    );
}

function exactKeys(value, keys) {

    if (
        !value ||
        typeof value !== "object" ||
        Array.isArray(value) ||
        Object.keys(value).length !== keys.length ||
        keys.some(key => !Object.hasOwn(value, key))
    ) {
        fail("ONLINE_HOURS_INVALID");
    }
}

function parseTime(value, closing = false) {

    if (closing && value === "24:00") {
        return 1440;
    }

    if (
        typeof value !== "string" ||
        !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)
    ) {
        fail("ONLINE_HOURS_TIME_INVALID");
    }

    const [hours, minutes] =
        value.split(":").map(Number);

    return hours * 60 + minutes;
}

function normalizeInterval(value) {

    if (typeof value.closed !== "boolean") {
        fail("ONLINE_HOURS_INVALID");
    }

    if (value.closed) {

        if (
            value.opensAt !== null ||
            value.closesAt !== null
        ) {
            fail("ONLINE_HOURS_CLOSED_DAY_INVALID");
        }

        return {
            closed: true,
            opensAt: null,
            closesAt: null
        };
    }

    const opensAt = parseTime(value.opensAt);
    const closesAt = parseTime(value.closesAt, true);

    if (opensAt >= closesAt) {
        fail("ONLINE_HOURS_INTERVAL_INVALID");
    }

    return {
        closed: false,
        opensAt: value.opensAt,
        closesAt: value.closesAt
    };
}

function validateCivilDate(value) {

    if (
        typeof value !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(value)
    ) {
        fail("ONLINE_HOURS_DATE_INVALID");
    }

    const date = new Date(value + "T00:00:00Z");

    if (
        !Number.isFinite(date.getTime()) ||
        date.toISOString().slice(0, 10) !== value
    ) {
        fail("ONLINE_HOURS_DATE_INVALID");
    }

    return value;
}

function normalizeManualClosure(value) {

    if (value === null) return null;

    if (
        typeof value !== "string" ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
            .test(value)
    ) {
        fail("ONLINE_HOURS_MANUAL_DATE_INVALID");
    }

    const date = new Date(value);

    if (
        !Number.isFinite(date.getTime()) ||
        date.toISOString() !== value
    ) {
        fail("ONLINE_HOURS_MANUAL_DATE_INVALID");
    }

    return value;
}

// =====================================
// VALIDAR CONFIGURACAO COMPLETA
// =====================================

function normalizeOnlineHours(input) {

    exactKeys(input, [
        "weekly",
        "exceptions",
        "manualClosedUntil"
    ]);

    if (
        !Array.isArray(input.weekly) ||
        input.weekly.length !== 7
    ) {
        fail("ONLINE_HOURS_WEEK_INVALID");
    }

    const weekdays = new Set();

    const weekly = input.weekly.map(day => {

        exactKeys(day, [
            "weekday",
            "closed",
            "opensAt",
            "closesAt"
        ]);

        if (
            !Number.isInteger(day.weekday) ||
            day.weekday < 1 ||
            day.weekday > 7 ||
            weekdays.has(day.weekday)
        ) {
            fail("ONLINE_HOURS_WEEK_INVALID");
        }

        weekdays.add(day.weekday);

        return {
            weekday: day.weekday,
            ...normalizeInterval(day)
        };

    }).sort((a, b) => a.weekday - b.weekday);

    if (
        !Array.isArray(input.exceptions) ||
        input.exceptions.length > 366
    ) {
        fail("ONLINE_HOURS_EXCEPTIONS_INVALID");
    }

    const dates = new Set();

    const exceptions = input.exceptions.map(day => {

        exactKeys(day, [
            "date",
            "closed",
            "opensAt",
            "closesAt"
        ]);

        const date = validateCivilDate(day.date);

        if (dates.has(date)) {
            fail("ONLINE_HOURS_DUPLICATE_DATE");
        }

        dates.add(date);

        return {
            date,
            ...normalizeInterval(day)
        };

    }).sort((a, b) => a.date.localeCompare(b.date));

    return {
        weekly,
        exceptions,

        manualClosedUntil:
            normalizeManualClosure(
                input.manualClosedUntil
            )
    };
}

// =====================================
// HORARIO LOCAL DA UNIDADE
// =====================================

function getLocalTime(now = new Date()) {

    if (
        !(now instanceof Date) ||
        !Number.isFinite(now.getTime())
    ) {
        fail("ONLINE_HOURS_CLOCK_INVALID");
    }

    const parts = Object.fromEntries(

        formatter.formatToParts(now)
            .filter(part => part.type !== "literal")
            .map(part => [part.type, part.value])
    );

    return {

        date:
            parts.year + "-" +
            parts.month + "-" +
            parts.day,

        weekday: WEEKDAYS[parts.weekday],

        minutes:
            Number(parts.hour) * 60 +
            Number(parts.minute)
    };
}

// =====================================
// DETERMINAR FUNCIONAMENTO
// =====================================

function evaluateOnlineHours(store, now = new Date()) {

    const local = getLocalTime(now);

    const base = {
        timeZone: TIME_ZONE,
        evaluatedAt: now.toISOString(),
        configured: store?.onlineHours != null
    };

    if (store?.active !== true) {

        return {
            ...base,
            open: false,
            reason: "store_inactive"
        };
    }

    // Compatibilidade com lojas antigas.
    // Nao fechar automaticamente lojas ainda
    // sem configuracao de horario.

    if (store.onlineHours == null) {

        return {
            ...base,
            open: true,
            reason: "not_configured"
        };
    }

    let settings;

    try {

        settings = normalizeOnlineHours(
            store.onlineHours
        );

    } catch {

        // Configuracao existente, mas invalida:
        // nao autorizar pedidos com dados inconsistentes.

        return {
            ...base,
            open: false,
            reason: "invalid_configuration"
        };
    }

    if (
        settings.manualClosedUntil &&
        Date.parse(settings.manualClosedUntil) >
            now.getTime()
    ) {

        return {
            ...base,
            open: false,
            reason: "manual_closed",
            manualClosedUntil:
                settings.manualClosedUntil
        };
    }

    const exception =
        settings.exceptions.find(
            day => day.date === local.date
        );

    const day = exception ||

        settings.weekly.find(
            item => item.weekday === local.weekday
        );

    const source = exception
        ? "exception"
        : "weekly";

    if (!day || day.closed) {

        return {
            ...base,
            open: false,
            reason: "closed_day",
            source
        };
    }

    const open =

        local.minutes >= parseTime(day.opensAt) &&

        local.minutes < parseTime(
            day.closesAt,
            true
        );

    return {

        ...base,

        open,

        reason: open
            ? "within_hours"
            : "outside_hours",

        source,

        opensAt: day.opensAt,

        closesAt: day.closesAt
    };
}

module.exports = {

    TIME_ZONE,

    normalizeOnlineHours,

    getLocalTime,

    evaluateOnlineHours
};

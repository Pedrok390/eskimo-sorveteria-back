"use strict";

const {

    normalizeCnpj,

    isValidCnpj

} = require("../../utils/validateCnpj");

// =====================================
// ERROS CONTROLADOS
// =====================================

function fail(code) {

    throw Object.assign(

        new Error(code),

        { code }
    );
}

// =====================================
// NORMALIZAR NUMERO DE SERIE
// =====================================

function normalizeSerial(value) {

    if (typeof value !== "string") {

        return "";
    }

    const serial = value
        .trim()
        .replace(/[:\s]/g, "")
        .toUpperCase();

    return /^[A-F0-9]+$/.test(serial)

        ? serial

        : "";
}

// =====================================
// VALIDAR RETORNO
// =====================================

function normalizeResponse(response) {

    if (

        typeof response !== "string" ||

        !response.trim() ||

        response.length > 65536

    ) {

        fail("ACBR_RESPONSE_INVALID");
    }

    const normalized = response

        .replace(/^\uFEFF/, "")

        .replace(/\u0000+$/, "")

        .trim();

    if (

        !normalized ||

        normalized.includes("\u0000")

    ) {

        fail("ACBR_RESPONSE_INVALID");
    }

    return normalized;
}

// =====================================
// VERIFICAR TITULARIDADE
// =====================================

function verifyCertificateOwnership({

    response,

    expectedSerial,

    issuerCnpj

}) {

    const serial =
        normalizeSerial(expectedSerial);

    const cnpj =
        normalizeCnpj(issuerCnpj);

    if (!serial) {

        fail("CERTIFICATE_SERIAL_INVALID");
    }

    if (!isValidCnpj(cnpj)) {

        fail("ISSUER_CNPJ_INVALID");
    }

    const lines = normalizeResponse(response)

        .split(/\r\n|\n|\r/)

        .map(line => line.trim())

        .filter(Boolean);

    const matches = [];

    for (const line of lines) {

        const fields = line

            .split("|")

            .map(field => field.trim());

        if (

            normalizeSerial(fields[0]) !== serial

        ) {

            continue;
        }

        // Cinco campos documentados.
        // Sete campos observados no ACBr instalado.

        if (

            fields.length !== 5 &&

            fields.length !== 7

        ) {

            fail("CERTIFICATE_FORMAT_UNSUPPORTED");
        }

        matches.push({

            cnpj: normalizeCnpj(fields[2]),

            fieldCount: fields.length
        });
    }

    if (matches.length !== 1) {

        fail("CERTIFICATE_NOT_UNIQUE");
    }

    const certificate = matches[0];

    if (!isValidCnpj(certificate.cnpj)) {

        fail("CERTIFICATE_CNPJ_INVALID");
    }

    return {

        serialMatched: true,

        validCertificateCnpj: true,

        sameRoot:

            certificate.cnpj.slice(0, 8) ===
            cnpj.slice(0, 8),

        ownershipVerified:

            certificate.cnpj === cnpj,

        fieldCount: certificate.fieldCount
    };
}

// =====================================
// INTERPRETAR STATUS DA SEFAZ
// =====================================

function parseServiceStatus(response) {

    const text = normalizeResponse(response);

    const fields = new Map();

    for (const line of text.split(/[\r\n|]+/)) {

        const separator = line.indexOf("=");

        if (separator < 1) {

            continue;
        }

        const key = line

            .slice(0, separator)

            .trim()

            .toLowerCase();

        if (

            !["cstat", "tpamb", "cuf"].includes(key)

        ) {

            continue;
        }

        if (fields.has(key)) {

            fail("SEFAZ_RESPONSE_AMBIGUOUS");
        }

        fields.set(

            key,

            line.slice(separator + 1).trim()
        );
    }

    const cStat = fields.get("cstat");

    const tpAmb = fields.get("tpamb");

    const cUF = fields.get("cuf");

    if (

        !/^\d{3}$/.test(cStat || "") ||

        !/^[12]$/.test(tpAmb || "") ||

        !/^\d{2}$/.test(cUF || "")

    ) {

        fail("SEFAZ_RESPONSE_INVALID");
    }

    if (tpAmb !== "2") {

        fail("SEFAZ_ENVIRONMENT_MISMATCH");
    }

    if (cUF !== "33") {

        fail("SEFAZ_STATE_MISMATCH");
    }

    return {

        cStat: Number(cStat),

        tpAmb: Number(tpAmb),

        cUF: Number(cUF),

        environment: "homologation",

        operational: cStat === "107"
    };
}

module.exports = {

    normalizeSerial,

    verifyCertificateOwnership,

    parseServiceStatus
};

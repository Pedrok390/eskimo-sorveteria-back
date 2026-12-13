
"use strict";

const crypto = require("node:crypto");

const {
    isValidCnpj
} = require("../../utils/validateCnpj");

const {
    parseXml
} = require("./nfceTransmissionResponse");

const NS =
    "http://www.portalfiscal.inf.br/nfe";

const MAX_RANGE = 1000;

function fail(code) {

    throw Object.assign(
        new Error(code),
        { code }
    );
}

function hash(value) {

    return crypto

        .createHash("sha256")

        .update(value, "utf8")

        .digest("hex");
}

function identifier(value) {

    if (

        typeof value !== "string" ||

        !/^[a-f0-9]{24}$/.test(value)

    ) {

        fail("NFCE_INVALIDATION_ID_INVALID");
    }

    return value;
}

function escapeXml(value) {

    return value

        .replace(/&/g, "&amp;")

        .replace(/</g, "&lt;")

        .replace(/>/g, "&gt;")

        .replace(/"/g, "&quot;")

        .replace(/'/g, "&apos;");
}

function validNumber(value) {

    return Number.isSafeInteger(value) &&

        value >= 1 &&

        value <= 999999999;
}

// =====================================
// VALIDAR DATA CIVIL
// =====================================

function validateDate(value) {

    if (

        typeof value !== "string" ||

        !/^\d{4}-\d{2}-\d{2}$/.test(value)

    ) {

        fail("NFCE_INVALIDATION_DATE_INVALID");
    }

    const date = new Date(value + "T00:00:00Z");

    if (

        !Number.isFinite(date.getTime()) ||

        date.toISOString().slice(0, 10) !== value

    ) {

        fail("NFCE_INVALIDATION_DATE_INVALID");
    }

    return date;
}

// =====================================
// PRAZO DE INUTILIZACAO
// =====================================

function calculateDeadline(gapDate) {

    const date = validateDate(gapDate);

    return new Date(

        Date.UTC(

            date.getUTCFullYear(),

            date.getUTCMonth() + 1,

            10
        )

    ).toISOString().slice(0, 10);
}

// =====================================
// VALIDAR JUSTIFICATIVA
// =====================================

function normalizeJustification(value) {

    if (typeof value !== "string") {

        fail("NFCE_INVALIDATION_JUSTIFICATION_INVALID");
    }

    const result = value.trim();

    if (

        result.length < 15 ||

        result.length > 255 ||

        /[\x00-\x1F\x7F]/.test(result)

    ) {

        fail("NFCE_INVALIDATION_JUSTIFICATION_INVALID");
    }

    return result;
}

// =====================================
// PREPARAR SOLICITACAO
// =====================================

function prepareExperimentalInvalidation(input) {

    if (

        input?.environment !== "homologation" ||

        input.experimentalInvalidationTest !== true ||

        input.simulation !== true

    ) {

        fail("NFCE_INVALIDATION_TEST_REQUIRED");
    }

    const storeId =
        identifier(input.storeId);

    if (

        input.actor?.role !== "owner" ||

        input.actor.storeId !== storeId

    ) {

        fail("NFCE_INVALIDATION_PERMISSION_DENIED");
    }

    const actorId =
        identifier(input.actor.userId);

    const {

        issuerCnpj,

        series,

        firstNumber,

        lastNumber,

        gapDate,

        requestedDate,

        evidence

    } = input;

    if (

        typeof issuerCnpj !== "string" ||

        !/^\d{14}$/.test(issuerCnpj) ||

        !isValidCnpj(issuerCnpj)

    ) {

        fail("NFCE_INVALIDATION_ISSUER_INVALID");
    }

    if (

        !Number.isSafeInteger(series) ||

        series < 1 ||

        series > 889

    ) {

        fail("NFCE_INVALIDATION_SERIES_INVALID");
    }

    if (

        !validNumber(firstNumber) ||

        !validNumber(lastNumber) ||

        lastNumber < firstNumber ||

        lastNumber - firstNumber + 1 > MAX_RANGE

    ) {

        fail("NFCE_INVALIDATION_RANGE_INVALID");
    }

    validateDate(gapDate);

    validateDate(requestedDate);

    if (

        gapDate < "2006-01-01" ||

        requestedDate < gapDate

    ) {

        fail("NFCE_INVALIDATION_DATE_INVALID");
    }

    const deadline =
        calculateDeadline(gapDate);

    const justification =
        normalizeJustification(
            input.justification
        );

    // =====================================
    // EVIDENCIA EXCLUSIVAMENTE FICTICIA
    // =====================================

    if (

        evidence?.source !== "test_fixture" ||

        evidence.complete !== true ||

        evidence.storeId !== storeId ||

        evidence.issuerCnpj !== issuerCnpj ||

        evidence.series !== series ||

        evidence.documentModel !== 65 ||

        evidence.gapDate !== gapDate ||

        !validNumber(evidence.lowerUsedNumber) ||

        !validNumber(evidence.upperUsedNumber) ||

        evidence.lowerUsedNumber >= firstNumber ||

        evidence.upperUsedNumber <= lastNumber ||

        !Array.isArray(evidence.numbers) ||

        evidence.numbers.length !==
            lastNumber - firstNumber + 1

    ) {

        fail("NFCE_INVALIDATION_EVIDENCE_INVALID");
    }

    const indexed = new Map();

    for (const item of evidence.numbers) {

        if (

            !validNumber(item?.number) ||

            item.number < firstNumber ||

            item.number > lastNumber ||

            indexed.has(item.number)

        ) {

            fail("NFCE_INVALIDATION_EVIDENCE_INVALID");
        }

        indexed.set(item.number, item);
    }

    for (

        let number = firstNumber;

        number <= lastNumber;

        number++

    ) {

        const item = indexed.get(number);

        if (

            !item ||

            item.status !== "unused" ||

            item.reserved !== false ||

            item.signed !== false ||

            item.transmissionAttempt !== false ||

            item.contingencyPending !== false ||

            item.previousInvalidation !== false

        ) {

            fail("NFCE_INVALIDATION_NUMBER_PROTECTED");
        }
    }

    // =====================================
    // IDENTIFICADOR OFICIAL DO PEDIDO
    // =====================================

    const year =
        gapDate.slice(2, 4);

    const requestId =

        "ID" +

        "33" +

        year +

        issuerCnpj +

        "65" +

        String(series).padStart(3, "0") +

        String(firstNumber).padStart(9, "0") +

        String(lastNumber).padStart(9, "0");

    const xml =

        '<inutNFe xmlns="' + NS + '" versao="4.00">' +

        '<infInut Id="' + requestId + '">' +

        "<tpAmb>2</tpAmb>" +

        "<xServ>INUTILIZAR</xServ>" +

        "<cUF>33</cUF>" +

        "<ano>" + year + "</ano>" +

        "<CNPJ>" + issuerCnpj + "</CNPJ>" +

        "<mod>65</mod>" +

        "<serie>" + series + "</serie>" +

        "<nNFIni>" + firstNumber + "</nNFIni>" +

        "<nNFFin>" + lastNumber + "</nNFFin>" +

        "<xJust>" +

            escapeXml(justification) +

        "</xJust>" +

        "</infInut></inutNFe>";

    const snapshot = {

        storeId,

        actorId,

        issuerCnpj,

        documentModel: 65,

        series,

        firstNumber,

        lastNumber,

        year,

        gapDate,

        requestedDate,

        deadline,

        overdue: requestedDate > deadline,

        justification,

        requestId,

        evidenceHash:
            hash(JSON.stringify(evidence)),

        xml,

        xmlHash: hash(xml)
    };

    return {

        ...snapshot,

        requestHash:
            hash(JSON.stringify(snapshot)),

        environment: "homologation",

        simulation: true,

        status: "prepared",

        signed: false,

        schemaValidated: false,

        persisted: false,

        transmitted: false,

        invalidated: false,

        simulatedInvalidation: false,

        automaticRetry: false,

        emissionEnabled: false
    };
}

// =====================================
// INTERPRETAR RETORNO EXPERIMENTAL
// =====================================

function child(node, name) {

    const matches = node.children.filter(item =>

        item.namespace === NS &&

        item.name === name
    );

    if (matches.length !== 1) {

        fail("NFCE_INVALIDATION_RESPONSE_INVALID");
    }

    return matches[0];
}

function value(node, name) {

    const field = child(node, name);

    if (field.children.length !== 0) {

        fail("NFCE_INVALIDATION_RESPONSE_INVALID");
    }

    return field.text.trim();
}

function interpretExperimentalInvalidation({

    request,

    responseXml,

    experimentalInvalidationTest = false

}) {

    if (

        experimentalInvalidationTest !== true ||

        request?.environment !== "homologation" ||

        request.simulation !== true ||

        request.status !== "prepared" ||

        request.invalidated !== false ||

        request.transmitted !== false ||

        request.emissionEnabled !== false

    ) {

        fail("NFCE_INVALIDATION_TEST_REQUIRED");
    }

    const {

        requestHash,

        environment,

        simulation,

        status,

        signed,

        schemaValidated,

        persisted,

        transmitted,

        invalidated,

        simulatedInvalidation,

        automaticRetry,

        emissionEnabled,

        ...snapshot

    } = request;

    if (

        hash(JSON.stringify(snapshot)) !== requestHash ||

        hash(request.xml) !== request.xmlHash

    ) {

        fail("NFCE_INVALIDATION_REQUEST_INTEGRITY");
    }

    const base = {

        storeId: request.storeId,

        requestId: request.requestId,

        requestHash,

        environment: "homologation",

        simulation: true,

        invalidated: false,

        transmitted: false,

        simulatedInvalidation: false,

        providerVerified: false,

        automaticRetry: false,

        emissionEnabled: false
    };

    try {

        const root = parseXml(responseXml);

        if (

            root.name !== "retInutNFe" ||

            root.namespace !== NS ||

            root.attributes.versao?.value !== "4.00"

        ) {

            fail("NFCE_INVALIDATION_RESPONSE_INVALID");
        }

        const info = child(root, "infInut");

        const cStat = value(info, "cStat");

        if (

            value(info, "tpAmb") !== "2" ||

            value(info, "cUF") !== "33" ||

            !/^\d{3}$/.test(cStat)

        ) {

            fail("NFCE_INVALIDATION_RESPONSE_INVALID");
        }

        if (cStat !== "102") {

            return {

                ...base,

                status: "review_required",

                cStat: Number(cStat)
            };
        }

        const fields = {

            ano: request.year,

            CNPJ: request.issuerCnpj,

            mod: "65",

            serie: String(request.series),

            nNFIni: String(request.firstNumber),

            nNFFin: String(request.lastNumber)
        };

        for (const [name, expected] of Object.entries(fields)) {

            if (value(info, name) !== expected) {

                fail("NFCE_INVALIDATION_RESPONSE_INVALID");
            }
        }

        const protocol =
            value(info, "nProt");

        const receivedAt =
            value(info, "dhRecbto");

        if (

            !/^(?:\d{15}|\d{17})$/.test(protocol) ||

            !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/
                .test(receivedAt) ||

            !Number.isFinite(Date.parse(receivedAt))

        ) {

            fail("NFCE_INVALIDATION_RESPONSE_INVALID");
        }

        return {

            ...base,

            status: "simulated_invalidated",

            cStat: 102,

            protocol,

            receivedAt,

            responseHash:
                hash(responseXml),

            simulatedInvalidation: true
        };

    } catch {

        return {

            ...base,

            status: "unknown"
        };
    }
}

module.exports = {

    MAX_RANGE,

    calculateDeadline,

    prepareExperimentalInvalidation,

    interpretExperimentalInvalidation
};

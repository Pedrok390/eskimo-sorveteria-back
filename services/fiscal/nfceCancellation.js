
"use strict";

const crypto = require("node:crypto");

const {
    parseXml,
    parseAuthorizationProtocol,
    readSignedDigest
} = require("./nfceTransmissionResponse");

const {
    isValidCnpj
} = require("../../utils/validateCnpj");

const NS =
    "http://www.portalfiscal.inf.br/nfe";

const EVENT_TYPE = "110111";

const MAX_MINUTES = 30;

function fail(code) {

    throw Object.assign(
        new Error(code),
        { code }
    );
}

function id(value) {

    const result = String(value ?? "");

    if (!/^[a-f0-9]{24}$/i.test(result)) {

        fail("NFCE_CANCEL_ID_INVALID");
    }

    return result.toLowerCase();
}

function hash(value) {

    return crypto
        .createHash("sha256")
        .update(value, "utf8")
        .digest("hex");
}

function escapeXml(value) {

    return value

        .replace(/&/g, "&amp;")

        .replace(/</g, "&lt;")

        .replace(/>/g, "&gt;")

        .replace(/"/g, "&quot;")

        .replace(/'/g, "&apos;");
}

function tag(name, value) {

    return "<" + name + ">" +

        escapeXml(String(value)) +

        "</" + name + ">";
}

function timestamp(value) {

    if (
        typeof value !== "string" ||

        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/
            .test(value) ||

        !Number.isFinite(Date.parse(value))
    ) {

        fail("NFCE_CANCEL_DATE_INVALID");
    }

    return Date.parse(value);
}

function normalizeJustification(value) {

    if (typeof value !== "string") {

        fail("NFCE_CANCEL_JUSTIFICATION_INVALID");
    }

    const result = value.trim();

    if (

        result.length < 15 ||

        result.length > 255 ||

        /[\x00-\x1F\x7F]/.test(result)

    ) {

        fail("NFCE_CANCEL_JUSTIFICATION_INVALID");
    }

    return result;
}

// =====================================
// VALIDAR DOCUMENTO E AUTORIZACAO
// =====================================

function validateAuthorization(
    storeId,
    document,
    transmission
) {

    if (!document || !transmission) {

        fail("NFCE_CANCEL_AUTHORIZATION_REQUIRED");
    }

    if (
        id(document.store) !== storeId ||

        id(transmission.store) !== storeId ||

        id(transmission.documentId) !==
            id(document._id)
    ) {

        fail("NFCE_CANCEL_STORE_MISMATCH");
    }

    if (
        document.environment !== "homologation" ||

        transmission.environment !== "homologation" ||

        document.documentModel !== 65 ||

        document.status !== "signed_offline" ||

        document.signatureVerified !== true ||

        document.schemaValidated !== true ||

        document.emissionEnabled !== false
    ) {

        fail("NFCE_CANCEL_DOCUMENT_INVALID");
    }

    // Somente autorizacoes simuladas nesta etapa.

    if (
        transmission.simulation !== true ||

        transmission.status !== "authorized" ||

        transmission.cStat !== 100 ||

        !transmission.protocolXml ||

        !transmission.protocol
    ) {

        fail("NFCE_CANCEL_AUTHORIZATION_REQUIRED");
    }

    if (
        typeof document.accessKey !== "string" ||

        !/^33\d{18}65\d{22}$/
            .test(document.accessKey) ||

        transmission.accessKey !==
            document.accessKey
    ) {

        fail("NFCE_CANCEL_KEY_INVALID");
    }

    if (
        typeof document.signedXml !== "string" ||

        hash(document.signedXml) !==
            document.xmlHash ||

        transmission.xmlHash !==
            document.xmlHash
    ) {

        fail("NFCE_CANCEL_DOCUMENT_INTEGRITY");
    }

    const digest = readSignedDigest(

        document.signedXml,

        document.accessKey
    );

    const protocol = parseAuthorizationProtocol(

        transmission.protocolXml,

        {
            accessKey: document.accessKey,

            digest
        }
    );

    if (
        protocol.protocol !==
            transmission.protocol ||

        protocol.receivedAt !==
            transmission.receivedAt
    ) {

        fail("NFCE_CANCEL_PROTOCOL_MISMATCH");
    }

    return protocol;
}

// =====================================
// PREPARAR EVENTO DE CANCELAMENTO
// =====================================

function prepareExperimentalCancellation({

    storeId,

    actor,

    document,

    transmission,

    merchandiseCirculated,

    justification,

    requestedAt,

    existingCancellation = null,

    experimentalCancellationTest = false

}) {

    if (experimentalCancellationTest !== true) {

        fail("NFCE_CANCEL_TEST_REQUIRED");
    }

    storeId = id(storeId);

    // Actor deve ser fornecido internamente.
    // Nao confiar em dados recebidos do cliente.

    if (actor?.role !== "owner") {

        fail("NFCE_CANCEL_PERMISSION_DENIED");
    }

    if (id(actor.storeId) !== storeId) {

        fail("NFCE_CANCEL_STORE_MISMATCH");
    }

    const actorId = id(actor.userId);

    if (existingCancellation !== null) {

        fail("NFCE_CANCEL_ALREADY_REQUESTED");
    }

    // A ausencia de informacao nao confirma
    // que a mercadoria permaneceu na loja.

    if (merchandiseCirculated !== false) {

        fail("NFCE_CANCEL_MERCHANDISE_CIRCULATED");
    }

    const protocol = validateAuthorization(

        storeId,

        document,

        transmission
    );

    const authorizationTime =
        timestamp(protocol.receivedAt);

    const requestTime =
        timestamp(requestedAt);

    const elapsedMs =
        requestTime - authorizationTime;

    if (elapsedMs < 0) {

        fail("NFCE_CANCEL_DATE_INVALID");
    }

    if (
        elapsedMs > MAX_MINUTES * 60000
    ) {

        fail("NFCE_CANCEL_DEADLINE_EXCEEDED");
    }

    justification =
        normalizeJustification(justification);

    const issuerCnpj =
        document.accessKey.slice(6, 20);

    if (!isValidCnpj(issuerCnpj)) {

        fail("NFCE_CANCEL_ISSUER_INVALID");
    }

    const eventId =

        "ID" +

        EVENT_TYPE +

        document.accessKey +

        "01";

    const xml =

        '<evento xmlns="' + NS + '" versao="1.00">' +

        '<infEvento Id="' + eventId + '">' +

        tag("cOrgao", "33") +

        tag("tpAmb", "2") +

        tag("CNPJ", issuerCnpj) +

        tag("chNFe", document.accessKey) +

        tag("dhEvento", requestedAt) +

        tag("tpEvento", EVENT_TYPE) +

        tag("nSeqEvento", "1") +

        tag("verEvento", "1.00") +

        '<detEvento versao="1.00">' +

        tag("descEvento", "Cancelamento") +

        tag("nProt", protocol.protocol) +

        tag("xJust", justification) +

        "</detEvento>" +

        "</infEvento>" +

        "</evento>";

    const snapshot = {

        storeId,

        documentId: id(document._id),

        actorId,

        accessKey: document.accessKey,

        issuerCnpj,

        documentXmlHash: document.xmlHash,

        authorizationProtocol:
            protocol.protocol,

        authorizedAt:
            protocol.receivedAt,

        requestedAt,

        merchandiseCirculated: false,

        eventType: EVENT_TYPE,

        eventSequence: 1,

        eventId,

        justification,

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

        transmitted: false,

        cancelled: false,

        simulatedCancellation: false,

        automaticRetry: false,

        emissionEnabled: false
    };
}

// =====================================
// LEITURA RESTRITA DO EVENTO
// =====================================

function child(node, name) {

    const matches =
        node.children.filter(item =>

            item.name === name &&

            item.namespace === NS
        );

    if (matches.length !== 1) {

        fail("NFCE_CANCEL_RESPONSE_FIELD_INVALID");
    }

    return matches[0];
}

function value(node, name) {

    const field = child(node, name);

    if (field.children.length !== 0) {

        fail("NFCE_CANCEL_RESPONSE_FIELD_INVALID");
    }

    return field.text.trim();
}

// =====================================
// INTERPRETAR RETORNO SIMULADO
// =====================================

function interpretExperimentalCancellation({

    request,

    responseXml,

    experimentalCancellationTest = false

}) {

    if (

        experimentalCancellationTest !== true ||

        request?.environment !== "homologation" ||

        request.simulation !== true ||

        request.status !== "prepared" ||

        request.transmitted !== false ||

        request.cancelled !== false ||

        request.emissionEnabled !== false

    ) {

        fail("NFCE_CANCEL_TEST_REQUIRED");
    }

    const {

        requestHash,

        environment,

        simulation,

        status,

        signed,

        schemaValidated,

        transmitted,

        cancelled,

        simulatedCancellation,

        automaticRetry,

        emissionEnabled,

        ...snapshot

    } = request;

    if (

        hash(JSON.stringify(snapshot)) !==
            requestHash ||

        hash(request.xml) !== request.xmlHash

    ) {

        fail("NFCE_CANCEL_REQUEST_INTEGRITY");
    }

    const base = {

        storeId: request.storeId,

        documentId: request.documentId,

        accessKey: request.accessKey,

        eventId: request.eventId,

        requestHash,

        simulation: true,

        environment: "homologation",

        cancelled: false,

        simulatedCancellation: false,

        transmitted: false,

        automaticRetry: false,

        emissionEnabled: false
    };

    try {

        const root =
            parseXml(responseXml);

        if (

            root.name !== "retEvento" ||

            root.namespace !== NS ||

            root.attributes.versao?.value !== "1.00"

        ) {

            fail("NFCE_CANCEL_RESPONSE_INVALID");
        }

        const info =
            child(root, "infEvento");

        if (

            value(info, "tpAmb") !== "2" ||

            value(info, "cOrgao") !== "33" ||

            value(info, "chNFe") !==
                request.accessKey ||

            value(info, "tpEvento") !==
                EVENT_TYPE ||

            value(info, "nSeqEvento") !== "1"

        ) {

            fail("NFCE_CANCEL_RESPONSE_CONTEXT_MISMATCH");
        }

        const rawStatus =
            value(info, "cStat");

        if (!/^\d{3}$/.test(rawStatus)) {

            fail("NFCE_CANCEL_RESPONSE_INVALID");
        }

        const cStat = Number(rawStatus);

        // Duplicidade nao confirma cancelamento.
        // Evento sem vinculo tambem nao confirma.

        if (cStat !== 135) {

            return {

                ...base,

                status: "review_required",

                cStat,

                reason:
                    cStat === 573
                        ? "DUPLICATE_REQUIRES_RECONCILIATION"
                        : "EVENT_REQUIRES_REVIEW"
            };
        }

        const protocol =
            value(info, "nProt");

        const registeredAt =
            value(info, "dhRegEvento");

        if (

            !/^\d{15}$/.test(protocol) ||

            timestamp(registeredAt) <
                timestamp(request.requestedAt)

        ) {

            fail("NFCE_CANCEL_EVENT_PROTOCOL_INVALID");
        }

        return {

            ...base,

            status: "simulated_cancelled",

            cStat,

            protocol,

            registeredAt,

            responseXml,

            responseHash: hash(responseXml),

            simulatedCancellation: true
        };

    } catch {

        return {

            ...base,

            status: "unknown",

            reason: "INVALID_OR_INCOMPLETE_RESPONSE"
        };
    }
}

module.exports = {

    MAX_MINUTES,

    normalizeJustification,

    prepareExperimentalCancellation,

    interpretExperimentalCancellation
};


"use strict";

const crypto = require("node:crypto");

const {
    parseXml
} = require("./nfceTransmissionResponse");

const {
    interpretExperimentalCancellation
} = require("./nfceCancellation");

const NS =
    "http://www.portalfiscal.inf.br/nfe";

function fail(code) {

    throw Object.assign(
        new Error(code),
        { code }
    );
}

function hash(xml) {

    return crypto

        .createHash("sha256")

        .update(xml, "utf8")

        .digest("hex");
}

function child(node, name) {

    const matches =
        node.children.filter(item =>

            item.name === name &&

            item.namespace === NS
        );

    if (matches.length !== 1) {

        fail("NFCE_CANCEL_RECOVERY_FIELD_INVALID");
    }

    return matches[0];
}

function value(node, name) {

    const field = child(node, name);

    if (field.children.length !== 0) {

        fail("NFCE_CANCEL_RECOVERY_FIELD_INVALID");
    }

    return field.text.trim();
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

        escapeXml(value) +

        "</" + name + ">";
}

function validateRoot(node, name) {

    if (

        node.name !== name ||

        node.namespace !== NS ||

        node.attributes.versao?.value !== "1.00"

    ) {

        fail("NFCE_CANCEL_RECOVERY_ROOT_INVALID");
    }
}

// =====================================
// EXTRAIR RETORNO INDIVIDUAL
// =====================================

function extractReturn(event) {

    validateRoot(event, "retEvento");

    const info =
        child(event, "infEvento");

    const fields = [

        "tpAmb",

        "cOrgao",

        "chNFe",

        "tpEvento",

        "nSeqEvento",

        "cStat"
    ];

    let xml =

        '<retEvento xmlns="' + NS + '" versao="1.00">' +

        "<infEvento>";

    for (const field of fields) {

        xml += tag(
            field,
            value(info, field)
        );
    }

    if (value(info, "cStat") === "135") {

        for (const field of [

            "nProt",

            "dhRegEvento"

        ]) {

            xml += tag(
                field,
                value(info, field)
            );
        }
    }

    return xml +

        "</infEvento>" +

        "</retEvento>";
}

// =====================================
// CONFERIR EVENTO ORIGINAL RECUPERADO
// =====================================

function validateRecoveredEvent(event, request) {

    validateRoot(event, "evento");

    const original =
        parseXml(request.xml);

    validateRoot(original, "evento");

    const expected =
        child(original, "infEvento");

    const actual =
        child(event, "infEvento");

    if (

        actual.attributes.Id?.value !==
            request.eventId ||

        actual.attributes.Id?.value !==
            expected.attributes.Id?.value
    ) {

        fail("NFCE_CANCEL_RECOVERY_EVENT_MISMATCH");
    }

    for (const field of [

        "cOrgao",

        "tpAmb",

        "CNPJ",

        "chNFe",

        "dhEvento",

        "tpEvento",

        "nSeqEvento",

        "verEvento"

    ]) {

        if (

            value(actual, field) !==
                value(expected, field)
        ) {

            fail("NFCE_CANCEL_RECOVERY_EVENT_MISMATCH");
        }
    }

    const expectedDetail =
        child(expected, "detEvento");

    const actualDetail =
        child(actual, "detEvento");

    if (

        actualDetail.attributes.versao?.value !==
            "1.00"
    ) {

        fail("NFCE_CANCEL_RECOVERY_EVENT_MISMATCH");
    }

    for (const field of [

        "descEvento",

        "nProt",

        "xJust"

    ]) {

        if (

            value(actualDetail, field) !==
                value(expectedDetail, field)
        ) {

            fail("NFCE_CANCEL_RECOVERY_EVENT_MISMATCH");
        }
    }
}

// =====================================
// NORMALIZAR FORMATOS DE RESPOSTA
// =====================================

function normalizeResponse(xml, request) {

    const root = parseXml(xml);

    if (root.name === "retEvento") {

        return {

            source: "individual_event",

            responseXml:
                extractReturn(root)
        };
    }

    if (root.name === "retEnvEvento") {

        validateRoot(root, "retEnvEvento");

        if (

            value(root, "tpAmb") !== "2" ||

            value(root, "cOrgao") !== "33" ||

            value(root, "cStat") !== "128"

        ) {

            fail("NFCE_CANCEL_RECOVERY_BATCH_INVALID");
        }

        return {

            source: "event_batch",

            responseXml:

                extractReturn(
                    child(root, "retEvento")
                )
        };
    }

    if (root.name === "procEventoNFe") {

        validateRoot(root, "procEventoNFe");

        validateRecoveredEvent(

            child(root, "evento"),

            request
        );

        return {

            source: "processed_event",

            responseXml:

                extractReturn(
                    child(root, "retEvento")
                )
        };
    }

    fail("NFCE_CANCEL_RECOVERY_ROOT_INVALID");
}

// =====================================
// INTERPRETAR RESPOSTA EXPERIMENTAL
// =====================================

function interpretExperimentalNativeResponse({

    request,

    responseXml,

    experimentalCancellationTest = false

}) {

    // Reutilizar as verificacoes de integridade
    // e ambiente do motor original.

    const unknown =
        interpretExperimentalCancellation({

            request,

            responseXml: "",

            experimentalCancellationTest
        });

    try {

        const normalized =
            normalizeResponse(
                responseXml,
                request
            );

        const result =
            interpretExperimentalCancellation({

                request,

                responseXml:
                    normalized.responseXml,

                experimentalCancellationTest
            });

        return {

            ...result,

            responseSource:
                normalized.source,

            originalResponseHash:
                hash(responseXml),

            providerVerified: false,

            eventSignatureVerified: false,

            nativeTransmissionEnabled: false
        };

    } catch {

        return {

            ...unknown,

            responseSource: null,

            providerVerified: false,

            eventSignatureVerified: false,

            nativeTransmissionEnabled: false
        };
    }
}

// =====================================
// RECONCILIAR RESULTADO INCONCLUSIVO
// =====================================

function reconcileExperimentalCancellation({

    request,

    previous,

    recoveredXml,

    experimentalCancellationTest = false

}) {

    if (experimentalCancellationTest !== true) {

        fail("NFCE_CANCEL_TEST_REQUIRED");
    }

    if (

        !previous ||

        previous.simulation !== true ||

        previous.cancelled !== false ||

        previous.transmitted !== false ||

        previous.simulatedCancellation !== false ||

        previous.emissionEnabled !== false ||

        !["unknown", "review_required"]
            .includes(previous.status)

    ) {

        fail("NFCE_CANCEL_RECOVERY_STATE_INVALID");
    }

    for (const field of [

        "storeId",

        "documentId",

        "accessKey",

        "eventId",

        "requestHash"

    ]) {

        if (

            previous[field] !== request?.[field]
        ) {

            fail("NFCE_CANCEL_RECOVERY_CONTEXT_MISMATCH");
        }
    }

    const result =
        interpretExperimentalNativeResponse({

            request,

            responseXml: recoveredXml,

            experimentalCancellationTest: true
        });

    // Uma resposta isolada nao comprova
    // que o evento recuperado e o original.

    if (

        result.responseSource !==
            "processed_event" ||

        result.status !==
            "simulated_cancelled"

    ) {

        return {

            ...previous,

            reconciliationStatus: "unresolved",

            recovered: false,

            automaticRetry: false,

            cancelled: false,

            transmitted: false,

            emissionEnabled: false
        };
    }

    return {

        ...result,

        previousStatus:
            previous.status,

        reconciliationStatus: "simulated_recovered",

        recovered: true,

        automaticRetry: false,

        cancelled: false,

        transmitted: false,

        emissionEnabled: false
    };
}

module.exports = {

    interpretExperimentalNativeResponse,

    reconcileExperimentalCancellation
};

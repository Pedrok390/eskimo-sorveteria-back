
"use strict";

const crypto = require("node:crypto");

const {
    calculateCheckDigit
} = require("./nfceDraft");

const {
    buildOfflineNfceBasket
} = require("./nfceBasket");

const {
    parseXml
} = require("./nfceTransmissionResponse");

const NS =
    "http://www.portalfiscal.inf.br/nfe";

function fail(code) {

    throw Object.assign(
        new Error(code),
        { code }
    );
}

// =====================================
// VALIDAR MOTIVO DA CONTINGENCIA
// =====================================

const TECHNICAL_REASONS = new Set([

    "sefaz_unavailable",

    "internet_unavailable",

    "connection_failed_before_send"
]);

function validateEligibility(context) {

    if (

        context?.experimentalContingencyTest !== true ||

        context.environment !== "homologation" ||

        context.simulation !== true

    ) {

        fail("NFCE_CONTINGENCY_TEST_REQUIRED");
    }

    // Qualquer tentativa anterior exige
    // tratamento especifico de reconciliacao.

    if (

        context.normalTransmissionState !==
            "never_submitted" ||

        context.previousAccessKey != null

    ) {

        fail("NFCE_CONTINGENCY_RECONCILIATION_REQUIRED");
    }

    if (

        !TECHNICAL_REASONS.has(
            context.reason
        )

    ) {

        fail("NFCE_CONTINGENCY_REASON_INVALID");
    }

    if (

        context.numberState !== "unused_test_number"

    ) {

        fail("NFCE_CONTINGENCY_NUMBER_UNVERIFIED");
    }

    return true;
}

// =====================================
// VALIDAR DATA E JUSTIFICATIVA
// =====================================

function validateTimestamp(value) {

    if (

        typeof value !== "string" ||

        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}-03:00$/
            .test(value)

    ) {

        fail("NFCE_CONTINGENCY_DATE_INVALID");
    }

    const time = Date.parse(value);

    if (!Number.isFinite(time)) {

        fail("NFCE_CONTINGENCY_DATE_INVALID");
    }

    const normalized =

        new Date(time - 10800000)

            .toISOString()

            .slice(0, 19) + "-03:00";

    if (normalized !== value) {

        fail("NFCE_CONTINGENCY_DATE_INVALID");
    }

    return time;
}

function normalizeJustification(value) {

    if (typeof value !== "string") {

        fail("NFCE_CONTINGENCY_JUSTIFICATION_INVALID");
    }

    const result = value.trim();

    if (

        result.length < 15 ||

        result.length > 255 ||

        /[\x00-\x1F\x7F]/.test(result)

    ) {

        fail("NFCE_CONTINGENCY_JUSTIFICATION_INVALID");
    }

    return result;
}

function escapeXml(value) {

    return value

        .replace(/&/g, "&amp;")

        .replace(/</g, "&lt;")

        .replace(/>/g, "&gt;")

        .replace(/"/g, "&quot;")

        .replace(/'/g, "&apos;");
}

function hash(value) {

    return crypto

        .createHash("sha256")

        .update(value, "utf8")

        .digest("hex");
}

// =====================================
// GERAR CHAVE DE CONTINGENCIA
// =====================================

function buildContingencyAccessKey(normalKey) {

    if (

        typeof normalKey !== "string" ||

        !/^33\d{18}65\d{22}$/.test(normalKey) ||

        normalKey[34] !== "1" ||

        calculateCheckDigit(
            normalKey.slice(0, 43)
        ) !== normalKey[43]

    ) {

        fail("NFCE_CONTINGENCY_KEY_INVALID");
    }

    // Preservar UF, data, CNPJ, modelo,
    // serie, numero e codigo numerico.
    // Alterar exclusivamente tpEmis e DV.

    const base =

        normalKey.slice(0, 34) +

        "9" +

        normalKey.slice(35, 43);

    return base + calculateCheckDigit(base);
}

// =====================================
// ALTERACAO RESTRITA DO XML
// =====================================

function replaceOnce(xml, pattern, replacement) {

    const matches =
        [...xml.matchAll(pattern)];

    if (matches.length !== 1) {

        fail("NFCE_CONTINGENCY_XML_STRUCTURE_INVALID");
    }

    return xml.replace(
        pattern,
        () => replacement
    );
}

function child(node, name) {

    const matches = node.children.filter(item =>

        item.namespace === NS &&

        item.name === name
    );

    if (matches.length !== 1) {

        fail("NFCE_CONTINGENCY_XML_STRUCTURE_INVALID");
    }

    return matches[0];
}

function value(node, name) {

    const field =
        child(node, name);

    if (field.children.length !== 0) {

        fail("NFCE_CONTINGENCY_XML_STRUCTURE_INVALID");
    }

    return field.text.trim();
}

// =====================================
// PREPARAR CESTA EM CONTINGENCIA
// =====================================

function buildExperimentalContingency({

    basket,

    context

}) {

    validateEligibility(context);

    if (

        !basket ||

        basket.environment !== "homologation" ||

        basket.offlineTest !== true ||

        basket.delivery != null

    ) {

        fail("NFCE_CONTINGENCY_BASKET_INVALID");
    }

    const issuedAt =
        validateTimestamp(basket.issuedAt);

    const startedAt =
        validateTimestamp(context.startedAt);

    if (startedAt > issuedAt) {

        fail("NFCE_CONTINGENCY_DATE_INVALID");
    }

    const justification =
        normalizeJustification(
            context.justification
        );

    // Gerar um novo rascunho internamente.
    // Nao converter XML autorizado ou assinado.

    const original =
        buildOfflineNfceBasket(basket);

    return convertExperimentalContingencyDraft({

        original,

        context,

        issuedAt: basket.issuedAt
    });
}

function convertExperimentalContingencyDraft({

    original,

    context,

    issuedAt: issuedAtValue

}) {

    validateEligibility(context);

    const issuedAt =
        validateTimestamp(issuedAtValue);

    const startedAt =
        validateTimestamp(context.startedAt);

    if (startedAt > issuedAt) {

        fail("NFCE_CONTINGENCY_DATE_INVALID");
    }

    const justification =
        normalizeJustification(context.justification);

    if (

        !original ||

        original.environment !== "homologation" ||

        original.documentModel !== 65 ||

        !Number.isSafeInteger(original.itemCount) ||

        original.itemCount < 1 ||

        original.schemaValidated !== false ||

        original.numberReserved === true ||

        original.persisted === true ||

        original.contingency === true

    ) {

        fail("NFCE_CONTINGENCY_DOCUMENT_INVALID");
    }

    const normalRoot =
        parseXml(original.xml);

    if (

        normalRoot.name !== "NFe" ||

        normalRoot.namespace !== NS ||

        normalRoot.children.length !== 1

    ) {

        fail("NFCE_CONTINGENCY_DOCUMENT_INVALID");
    }

    const normalInfo =
        child(normalRoot, "infNFe");

    const normalIde =
        child(normalInfo, "ide");

    if (

        normalInfo.attributes.Id?.value !==
            "NFe" + original.accessKey ||

        value(normalIde, "tpEmis") !== "1" ||

        value(normalIde, "tpAmb") !== "2" ||

        value(normalIde, "mod") !== "65" ||

        value(normalIde, "indPres") !== "1" ||

        value(normalIde, "dhEmi") !== issuedAtValue ||

        value(normalIde, "cDV") !==
            original.accessKey.at(-1) ||

        normalIde.children.some(node =>
            ["dhCont", "xJust"].includes(node.name)
        )

    ) {

        fail("NFCE_CONTINGENCY_DOCUMENT_INVALID");
    }

    if (

        original.signed !== false ||

        original.authorized !== false ||

        original.transmitted !== false ||

        original.emissionEnabled !== false

    ) {

        fail("NFCE_CONTINGENCY_DOCUMENT_INVALID");
    }

    const accessKey =
        buildContingencyAccessKey(
            original.accessKey
        );

    let xml = replaceOnce(

        original.xml,

        /<infNFe Id="NFe\d{44}" versao="4\.00">/g,

        '<infNFe Id="NFe' +

            accessKey +

            '" versao="4.00">'
    );

    const sections =

        [...xml.matchAll(
            /<ide>[\s\S]*?<\/ide>/g
        )];

    if (sections.length !== 1) {

        fail("NFCE_CONTINGENCY_XML_STRUCTURE_INVALID");
    }

    let ide = sections[0][0];

    ide = replaceOnce(

        ide,

        /<tpEmis>1<\/tpEmis>/g,

        "<tpEmis>9</tpEmis>"
    );

    ide = replaceOnce(

        ide,

        /<cDV>\d<\/cDV>/g,

        "<cDV>" +

            accessKey[43] +

            "</cDV>"
    );

    ide = replaceOnce(

        ide,

        /<\/ide>/g,

        "<dhCont>" +

            context.startedAt +

            "</dhCont>" +

        "<xJust>" +

            escapeXml(justification) +

            "</xJust></ide>"
    );

    xml = replaceOnce(

        xml,

        /<ide>[\s\S]*?<\/ide>/g,

        ide
    );

    // Validar estrutura e correspondencia
    // dos campos antes de retornar.

    const root = parseXml(xml);

    if (

        root.name !== "NFe" ||

        root.namespace !== NS ||

        root.children.length !== 1

    ) {

        fail("NFCE_CONTINGENCY_XML_STRUCTURE_INVALID");
    }

    const info =
        child(root, "infNFe");

    const identification =
        child(info, "ide");

    if (

        info.attributes.Id?.value !==
            "NFe" + accessKey ||

        value(identification, "mod") !== "65" ||

        value(identification, "tpAmb") !== "2" ||

        value(identification, "tpEmis") !== "9" ||

        value(identification, "indPres") !== "1" ||

        value(identification, "cDV") !== accessKey[43] ||

        value(identification, "dhCont") !== context.startedAt ||

        value(identification, "xJust") !== justification

    ) {

        fail("NFCE_CONTINGENCY_XML_INTEGRITY");
    }

    // Nenhuma reserva de numeracao e feita.
    // O prazo de 24h abaixo e um alerta
    // operacional conservador, nao o prazo legal.

    const operationalAlertAt =

        new Date(

            issuedAt + 24 * 60 * 60 * 1000

        ).toISOString();

    return {

        ...original,

        accessKey,

        xml,

        xmlHash: hash(xml),

        environment: "homologation",

        emissionType: 9,

        contingency: true,

        contingencyIssuedAt:
            issuedAtValue,

        contingencyStartedAt:
            context.startedAt,

        contingencyReason:
            context.reason,

        contingencyJustification:
            justification,

        operationalAlertAt,

        legalDeadlineVerified: false,

        simulation: true,

        status: "prepared_offline",

        numberReserved: false,

        signed: false,

        schemaValidated: false,

        authorized: false,

        transmitted: false,

        queued: false,

        automaticRetry: false,

        emissionEnabled: false
    };
}

function assertContingencyXml(draft, xml) {

    if (

        draft?.environment !== "homologation" ||

        draft.documentModel !== 65 ||

        draft.contingency !== true ||

        draft.simulation !== true ||

        draft.emissionType !== 9 ||

        draft.authorized !== false ||

        draft.transmitted !== false ||

        draft.emissionEnabled !== false ||

        draft.numberReserved !== false ||

        !TECHNICAL_REASONS.has(
            draft.contingencyReason
        ) ||

        !/^33\d{18}65\d{22}$/.test(
            draft.accessKey || ""
        ) ||

        draft.accessKey[34] !== "9" ||

        calculateCheckDigit(
            draft.accessKey.slice(0, 43)
        ) !== draft.accessKey[43]

    ) {

        fail("NFCE_CONTINGENCY_SIGNING_INVALID");
    }

    const issuedAt =
        validateTimestamp(
            draft.contingencyIssuedAt
        );

    const startedAt =
        validateTimestamp(
            draft.contingencyStartedAt
        );

    if (startedAt > issuedAt) {

        fail("NFCE_CONTINGENCY_DATE_INVALID");
    }

    const justification =
        normalizeJustification(
            draft.contingencyJustification
        );

    const root = parseXml(xml);

    if (

        root.name !== "NFe" ||

        root.namespace !== NS

    ) {

        fail("NFCE_CONTINGENCY_XML_INTEGRITY");
    }

    const info = child(root, "infNFe");

    const ide = child(info, "ide");

    const issuer = child(info, "emit");

    const expected = {

        cUF: "33",

        mod: "65",

        tpAmb: "2",

        tpEmis: "9",

        indPres: "1",

        cDV: draft.accessKey[43],

        dhEmi: draft.contingencyIssuedAt,

        dhCont: draft.contingencyStartedAt,

        xJust: justification,

        cNF: draft.accessKey.slice(35, 43)
    };

    for (const [field, content] of Object.entries(expected)) {

        if (value(ide, field) !== content) {

            fail("NFCE_CONTINGENCY_XML_INTEGRITY");
        }
    }

    if (

        info.attributes.Id?.value !==
            "NFe" + draft.accessKey ||

        value(issuer, "CNPJ") !==
            draft.accessKey.slice(6, 20) ||

        value(ide, "serie").padStart(3, "0") !==
            draft.accessKey.slice(22, 25) ||

        value(ide, "nNF").padStart(9, "0") !==
            draft.accessKey.slice(25, 34) ||

        draft.contingencyIssuedAt.slice(2, 4) +
            draft.contingencyIssuedAt.slice(5, 7) !==
                draft.accessKey.slice(2, 6)

    ) {

        fail("NFCE_CONTINGENCY_XML_INTEGRITY");
    }

    return true;
}

module.exports = {

    validateEligibility,

    buildContingencyAccessKey,

    buildExperimentalContingency,

    convertExperimentalContingencyDraft,

    assertContingencyXml
};

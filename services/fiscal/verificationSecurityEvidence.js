"use strict";

const {

    validateSecurityApproval

} = require("./certificateChainGate");

// =====================================
// POLITICA DE SEGURANCA
// =====================================

const SECURITY_POLICY_VERSION = 1;

const EVIDENCE_FIELDS = Object.freeze([

    "policyVersion",

    "chainVerified",

    "revocationVerified",

    "officialRootMatched",

    "rootVersion",

    "rootFingerprint256",

    "chainElements",

    "revocationMode",

    "checkedAt"
]);

// =====================================
// ERROS CONTROLADOS
// =====================================

function fail() {

    throw Object.assign(

        new Error(
            "Evidencia de seguranca fiscal invalida."
        ),

        {
            code: "FISCAL_SECURITY_EVIDENCE_INVALID"
        }
    );
}

// =====================================
// VALIDAR DATA
// =====================================

function parseTimestamp(value) {

    if (value instanceof Date) {

        const time = value.getTime();

        return Number.isFinite(time)
            ? time
            : null;
    }

    if (typeof value !== "string") {
        return null;
    }

    const time = Date.parse(value);

    if (!Number.isFinite(time)) {
        return null;
    }

    if (
        new Date(time).toISOString() !== value
    ) {
        return null;
    }

    return time;
}

// =====================================
// CRIAR EVIDENCIA
// =====================================

function createSecurityEvidence(
    approval,
    checkedAt = Date.now()
) {

    const verified =
        validateSecurityApproval(approval);

    if (!Number.isFinite(checkedAt)) {
        fail();
    }

    const date = new Date(checkedAt);

    if (!Number.isFinite(date.getTime())) {
        fail();
    }

    return {

        policyVersion:
            SECURITY_POLICY_VERSION,

        chainVerified:
            verified.chainVerified,

        revocationVerified:
            verified.revocationVerified,

        officialRootMatched:
            verified.officialRootMatched,

        rootVersion:
            verified.rootVersion,

        rootFingerprint256:
            verified.rootFingerprint256,

        chainElements:
            verified.chainElements,

        revocationMode:
            verified.revocationMode,

        checkedAt:
            date.toISOString()
    };
}

// =====================================
// VALIDAR EVIDENCIA ARMAZENADA
// =====================================

function validateSecurityEvidence(
    evidence,
    {

        createdAt,

        now = Date.now()

    } = {}
) {

    if (

        !evidence ||

        typeof evidence !== "object" ||

        Array.isArray(evidence) ||

        evidence.policyVersion !==
            SECURITY_POLICY_VERSION ||

        !Number.isFinite(now)
    ) {

        return false;
    }

    // ---------------------------------
    // REJEITAR CAMPOS DESCONHECIDOS
    // ---------------------------------

    const fields = Object.keys(evidence);

    if (

        fields.length !==
            EVIDENCE_FIELDS.length ||

        !EVIDENCE_FIELDS.every(field =>

            Object.hasOwn(evidence, field)
        )
    ) {

        return false;
    }

    // ---------------------------------
    // VALIDAR ORDEM CRONOLOGICA
    // ---------------------------------

    const securityTime =
        parseTimestamp(evidence.checkedAt);

    const recordTime =
        parseTimestamp(createdAt);

    if (

        securityTime === null ||

        recordTime === null ||

        securityTime > recordTime ||

        recordTime > now
    ) {

        return false;
    }

    // ---------------------------------
    // REVALIDAR POLITICA DE SEGURANCA
    // ---------------------------------

    try {

        validateSecurityApproval({

            chainVerified:
                evidence.chainVerified,

            revocationVerified:
                evidence.revocationVerified,

            officialRootMatched:
                evidence.officialRootMatched,

            rootVersion:
                evidence.rootVersion,

            rootFingerprint256:
                evidence.rootFingerprint256,

            chainElements:
                evidence.chainElements,

            revocationMode:
                evidence.revocationMode,

            emissionEnabled: false
        });

        return true;

    } catch {

        return false;
    }
}

// =====================================
// SERIALIZAR SOMENTE CAMPOS AUTORIZADOS
// =====================================

function serializeSecurityEvidence(
    evidence,
    context
) {

    if (
        !validateSecurityEvidence(
            evidence,
            context
        )
    ) {

        return null;
    }

    return {

        policyVersion:
            evidence.policyVersion,

        chainVerified:
            evidence.chainVerified,

        revocationVerified:
            evidence.revocationVerified,

        officialRootMatched:
            evidence.officialRootMatched,

        rootVersion:
            evidence.rootVersion,

        rootFingerprint256:
            evidence.rootFingerprint256,

        chainElements:
            evidence.chainElements,

        revocationMode:
            evidence.revocationMode,

        checkedAt:
            new Date(
                evidence.checkedAt
            ).toISOString()
    };
}


// =====================================
// EVIDENCIA VIGENTE PARA NOVA AUDITORIA
// =====================================

function validateFreshSecurityEvidence(
    evidence,
    {

        createdAt,

        now = Date.now()

    } = {}
) {

    if (

        !validateSecurityEvidence(

            evidence,

            {
                createdAt,
                now
            }
        )

    ) {

        return false;
    }

    const checkedAt =
        parseTimestamp(
            evidence.checkedAt
        );

    const maxAge =
        24 * 60 * 60 * 1000;

    return (

        checkedAt !== null &&

        now >= checkedAt &&

        now - checkedAt < maxAge
    );
}

module.exports = {

    validateFreshSecurityEvidence,

    SECURITY_POLICY_VERSION,

    createSecurityEvidence,

    validateSecurityEvidence,

    serializeSecurityEvidence
};

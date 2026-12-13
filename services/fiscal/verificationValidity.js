"use strict";

// =====================================
// PRAZOS INTERNOS DE ATUALIZACAO
// =====================================

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const RECHECK_AFTER = Object.freeze({

    automatic: DAY,

    registration_cisc: 30 * DAY,

    credential_homologation_ccc: 30 * DAY,

    credential_production_ccc: 30 * DAY
});

const MANUAL_ENVIRONMENTS = Object.freeze({

    registration_cisc: null,

    credential_homologation_ccc: "homologation",

    credential_production_ccc: "production"
});

// =====================================
// VALIDAR DATAS
// =====================================

function timestamp(value) {

    if (
        !(value instanceof Date) &&
        typeof value !== "string"
    ) {
        return null;
    }

    if (value === "") {
        return null;
    }

    const time = new Date(value).getTime();

    return Number.isFinite(time)
        ? time
        : null;
}

// =====================================
// GERAR RESULTADO PADRONIZADO
// =====================================

function validity(state, validUntil = null) {

    return {

        state,

        current: state === "current",

        validUntil:
            validUntil === null
                ? null
                : new Date(validUntil).toISOString()
    };
}

// =====================================
// VALIDAR CERTIFICADO
// =====================================

function certificateIsValid(certificate, now) {

    if (
        !certificate ||

        ![
            "pending_verification",
            "verified"
        ].includes(certificate.status)
    ) {
        return false;
    }

    const start = timestamp(
        certificate.validFrom
    );

    const end = timestamp(
        certificate.validTo
    );

    return (

        start !== null &&

        end !== null &&

        start < end &&

        now >= start &&

        now < end
    );
}

// =====================================
// AVALIAR VALIDADE DA VERIFICACAO
// =====================================

function evaluateBaseVerificationValidity({

    kind,

    record,

    snapshot,

    matches,

    now = Date.now()

}) {

    if (
        !Object.hasOwn(RECHECK_AFTER, kind) ||
        !Number.isFinite(now)
    ) {
        return validity("invalid_record");
    }

    if (!record) {
        return validity("pending");
    }

    if (!snapshot || matches !== true) {
        return validity("outdated");
    }

    if (record.kind !== kind) {
        return validity("invalid_record");
    }

    const createdAt = timestamp(
        record.createdAt
    );

    if (
        createdAt === null ||
        createdAt > now
    ) {
        return validity("invalid_timestamp");
    }

    // =================================
    // VERIFICACAO AUTOMATICA
    // =================================

    if (kind === "automatic") {

        if (record.outcome !== "passed") {
            return validity("not_approved");
        }

        if (
            record.environment !== "homologation" ||

            record.documentModel !== 65 ||

            record.ownershipVerified !== true ||

            record.serviceCode !== 107 ||

            record.failureCode != null
        ) {
            return validity("invalid_record");
        }

        const certificate =
            snapshot.certificateValidity;

        if (
            !certificateIsValid(
                certificate,
                now
            )
        ) {
            return validity(
                "certificate_invalid"
            );
        }

        const validFrom = timestamp(
            certificate.validFrom
        );

        const validTo = timestamp(
            certificate.validTo
        );

        if (
            createdAt < validFrom ||
            createdAt >= validTo
        ) {
            return validity(
                "invalid_timestamp"
            );
        }

        const deadline = Math.min(

            createdAt + RECHECK_AFTER.automatic,

            validTo
        );

        return validity(

            now >= deadline
                ? "expired"
                : "current",

            deadline
        );
    }

    // =================================
    // CONFERENCIAS MANUAIS
    // =================================

    if (record.outcome !== "confirmed") {
        return validity("not_approved");
    }

    const expectedEnvironment =
        MANUAL_ENVIRONMENTS[kind];

    const expectedModel =
        kind === "registration_cisc"
            ? null
            : 65;

    if (

        record.environment !==
            expectedEnvironment ||

        record.documentModel !==
            expectedModel ||

        record.failureCode != null
    ) {
        return validity("invalid_record");
    }

    const evidenceAt = timestamp(
        record.evidenceAt
    );

    if (

        evidenceAt === null ||

        evidenceAt > createdAt ||

        evidenceAt > now

    ) {
        return validity("invalid_timestamp");
    }

    // Utilizar a data da consulta oficial,
    // e nao a data do registro no sistema.

    const deadline =
        evidenceAt + RECHECK_AFTER[kind];

    return validity(

        now >= deadline
            ? "expired"
            : "current",

        deadline
    );
}


// =====================================
// POLITICA DE SEGURANCA OBRIGATORIA
// =====================================

const {

    validateSecurityEvidence

} = require("./verificationSecurityEvidence");

const SECURITY_MAX_AGE =
    24 * 60 * 60 * 1000;

// =====================================
// RESULTADO NAO VIGENTE
// =====================================

function invalidSecurityRecord() {

    return {

        state: "invalid_record",

        current: false,

        validUntil: null
    };
}

// =====================================
// NORMALIZAR EVIDENCIA
// =====================================

function normalizeStoredSecurityEvidence(record) {

    const evidence =
        record?.securityEvidence;

    if (
        typeof evidence?.toObject === "function"
    ) {

        return evidence.toObject();
    }

    return evidence;
}

// =====================================
// AVALIAR VALIDADE COMPLETA
// =====================================

function evaluateVerificationValidity(input) {

    const now =
        input.now === undefined

            ? Date.now()

            : input.now;

    // Preservar as regras anteriores de
    // cadastro, certificado e temporalidade.

    const result =
        evaluateBaseVerificationValidity({

            ...input,

            now
        });

    // Conferencias manuais continuam
    // independentes do certificado.

    if (input.kind !== "automatic") {

        return result;
    }

    // Nao modificar resultados negativos,
    // pendentes ou desatualizados.

    if (

        !["current", "expired"].includes(
            result.state
        )

    ) {

        return result;
    }

    // =================================
    // EXIGIR EVIDENCIA DA NOVA POLITICA
    // =================================

    const record = input.record;

    const evidence =
        normalizeStoredSecurityEvidence(
            record
        );

    if (

        !validateSecurityEvidence(

            evidence,

            {

                createdAt:
                    record?.createdAt,

                now
            }
        )

    ) {

        return invalidSecurityRecord();
    }

    // =================================
    // LIMITAR PRAZO PELA DATA DA
    // VALIDACAO DE SEGURANCA
    // =================================

    const securityTime =
        new Date(
            evidence.checkedAt
        ).getTime();

    const originalDeadline =
        Date.parse(
            result.validUntil
        );

    if (

        !Number.isFinite(securityTime) ||

        !Number.isFinite(originalDeadline)

    ) {

        return invalidSecurityRecord();
    }

    const securityDeadline =

        securityTime + SECURITY_MAX_AGE;

    const deadline = Math.min(

        originalDeadline,

        securityDeadline
    );

    if (

        !Number.isFinite(deadline) ||

        !Number.isFinite(
            new Date(deadline).getTime()
        )

    ) {

        return invalidSecurityRecord();
    }

    const current =
        now < deadline;

    return {

        state:
            current
                ? "current"
                : "expired",

        current,

        validUntil:
            new Date(deadline).toISOString()
    };
}

module.exports = {

    RECHECK_AFTER,

    certificateIsValid,

    evaluateVerificationValidity
};

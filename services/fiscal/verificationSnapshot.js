"use strict";

const crypto = require("node:crypto");

const {
    normalizeCnpj,
    isValidCnpj
} = require("../../utils/validateCnpj");

// =====================================
// VALIDACOES
// =====================================

function fail(code) {
    throw Object.assign(
        new Error(code),
        { code }
    );
}

function normalizeId(value) {

    const id = String(value ?? "");

    if (!/^[a-f0-9]{24}$/i.test(id)) {
        fail("FISCAL_SNAPSHOT_ID_INVALID");
    }

    return id.toLowerCase();
}

function normalizeDate(value) {

    if (value === null || value === undefined) {
        fail("FISCAL_SNAPSHOT_DATE_INVALID");
    }

    const date = new Date(value);

    if (!Number.isFinite(date.getTime())) {
        fail("FISCAL_SNAPSHOT_DATE_INVALID");
    }

    return date.toISOString();
}

function requiredText(value) {

    if (
        typeof value !== "string" ||
        !value.trim()
    ) {
        fail("FISCAL_SNAPSHOT_FIELD_INVALID");
    }

    return value.trim();
}

function revision(value) {

    const result = value ?? 0;

    if (
        !Number.isSafeInteger(result) ||
        result < 0
    ) {
        fail("FISCAL_SNAPSHOT_REVISION_INVALID");
    }

    return result;
}

// =====================================
// GERAR IDENTIFICADOR SHA-256
// =====================================

function hash(values) {

    return crypto
        .createHash("sha256")
        .update(
            JSON.stringify(values),
            "utf8"
        )
        .digest("hex");
}

// =====================================
// VERSAO DO EMITENTE
// =====================================

function createIssuerSnapshot(issuer) {

    if (!issuer || !issuer.address) {
        fail("FISCAL_SNAPSHOT_ISSUER_INVALID");
    }

    const cnpj = normalizeCnpj(issuer.cnpj);

    if (!isValidCnpj(cnpj)) {
        fail("FISCAL_SNAPSHOT_CNPJ_INVALID");
    }

    if (issuer.address.state !== "RJ") {
        fail("FISCAL_SNAPSHOT_STATE_INVALID");
    }

    if (
        !/^[0-9]{8}$/.test(
            issuer.stateRegistration
        ) ||

        ![1, 2, 3, 4].includes(
            issuer.taxRegime
        )
    ) {
        fail("FISCAL_SNAPSHOT_ISSUER_INVALID");
    }

    const address = issuer.address;

    return hash([

        "issuer-v1",

        normalizeId(issuer._id),
        normalizeId(issuer.store),

        revision(issuer.__v),

        normalizeDate(issuer.updatedAt),

        cnpj,

        requiredText(issuer.legalName),

        issuer.tradeName || "",

        issuer.stateRegistration,

        issuer.taxRegime,

        requiredText(address.street),
        requiredText(address.number),

        address.complement || "",

        requiredText(address.neighborhood),
        requiredText(address.city),
        requiredText(address.cityCode),
        requiredText(address.state),
        requiredText(address.zipCode)
    ]);
}

// =====================================
// VERSAO DO CERTIFICADO
// =====================================

function createCertificateSnapshot(record) {

    if (
        !record ||

        !record.metadata ||

        record.environment !== "homologation" ||

        record.certificateType !== "A1"
    ) {
        fail("FISCAL_SNAPSHOT_CERTIFICATE_INVALID");
    }

    if (
        ![
            "pending_verification",
            "verified",
            "revoked",
            "disabled"
        ].includes(record.status)
    ) {
        fail("FISCAL_SNAPSHOT_CERTIFICATE_INVALID");
    }

    return hash([

        "certificate-v1",

        normalizeId(record._id),
        normalizeId(record.store),

        revision(record.__v),

        normalizeDate(record.updatedAt),

        record.environment,
        record.certificateType,
        record.status,

        requiredText(
            record.metadata.fingerprint256
        ),

        requiredText(
            record.metadata.serialNumber
        ),

        normalizeDate(
            record.metadata.validFrom
        ),

        normalizeDate(
            record.metadata.validTo
        )
    ]);
}

// =====================================
// IDENTIFICAR CONJUNTO DE CONFIGURACOES
// =====================================

function createVerificationSnapshot({

    issuer,

    certificate = null

}) {

    const storeId = normalizeId(
        issuer?.store
    );

    if (
        certificate &&

        normalizeId(certificate.store) !== storeId
    ) {
        fail("FISCAL_SNAPSHOT_STORE_MISMATCH");
    }

    return {

        storeId,

        issuerRevision:
            createIssuerSnapshot(issuer),

        certificateRevision:
            certificate
                ? createCertificateSnapshot(
                    certificate
                )
                : null
    };
}

// =====================================
// COMPARAR COM UMA VERIFICACAO ANTERIOR
// =====================================

function matchesVerificationSnapshot(
    audit,
    snapshot
) {

    if (
        !audit ||
        !snapshot ||

        String(audit.store).toLowerCase() !==
            snapshot.storeId ||

        audit.issuerRevision !==
            snapshot.issuerRevision
    ) {
        return false;
    }

    if (audit.kind === "automatic") {

        return Boolean(

            audit.certificateRevision &&

            snapshot.certificateRevision &&

            audit.certificateRevision ===
                snapshot.certificateRevision
        );
    }

    if (
        [
            "registration_cisc",
            "credential_homologation_ccc",
            "credential_production_ccc"
        ].includes(audit.kind)
    ) {

        // Conferencias manuais dependem
        // do cadastro fiscal, nao do PFX.

        return true;
    }

    return false;
}

module.exports = {

    createIssuerSnapshot,

    createCertificateSnapshot,

    createVerificationSnapshot,

    matchesVerificationSnapshot
};

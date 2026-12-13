"use strict";

const {
    isApprovalEnvironment
} = require("../../config/environment");

const {
    normalizeCnpj,
    isValidCnpj
} = require("../../utils/validateCnpj");

// =====================================
// CONFIGURACOES
// =====================================

const ENVIRONMENT = "homologation";

const ALLOWED_STATUS = new Set([
    "pending_verification",
    "verified"
]);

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
// VALIDAR UNIDADE
// =====================================

function normalizeStoreId(value) {
    if (
        typeof value !== "string" ||
        !/^[a-f0-9]{24}$/i.test(value)
    ) {
        fail("FISCAL_STORE_INVALID");
    }

    return value.toLowerCase();
}

// =====================================
// VALIDAR AMBIENTE
// =====================================

function assertApprovalEnvironment(
    connection,
    env
) {
    if (
        !isApprovalEnvironment(
            connection,
            "FISCAL_CERTIFICATE_TEST_ENABLED",
            env
        )
    ) {
        fail("FISCAL_APPROVAL_ENVIRONMENT_REQUIRED");
    }
}

// =====================================
// VALIDAR EMITENTE
// =====================================

function validateIssuer(issuer, storeId) {

    if (!issuer) {
        fail("FISCAL_ISSUER_NOT_FOUND");
    }

    if (
        String(issuer.store).toLowerCase() !== storeId
    ) {
        fail("FISCAL_ISSUER_STORE_MISMATCH");
    }

    if (issuer.address?.state !== "RJ") {
        fail("FISCAL_STATE_UNSUPPORTED");
    }

    const cnpj = normalizeCnpj(issuer.cnpj);

    if (!isValidCnpj(cnpj)) {
        fail("FISCAL_ISSUER_CNPJ_INVALID");
    }

    return cnpj;
}

// =====================================
// VALIDAR REGISTRO DO CERTIFICADO
// =====================================

function validateRecord(record, storeId) {

    if (!record) {
        fail("FISCAL_CERTIFICATE_NOT_FOUND");
    }

    if (
        String(record.store).toLowerCase() !== storeId
    ) {
        fail("FISCAL_CERTIFICATE_STORE_MISMATCH");
    }

    if (
        record.environment !== ENVIRONMENT ||
        record.certificateType !== "A1"
    ) {
        fail("FISCAL_CERTIFICATE_UNSUPPORTED");
    }

    if (!ALLOWED_STATUS.has(record.status)) {
        fail("FISCAL_CERTIFICATE_BLOCKED");
    }

    if (!record.encrypted || !record.metadata) {
        fail("FISCAL_CERTIFICATE_RECORD_INVALID");
    }

    const validFrom = new Date(
        record.metadata.validFrom
    ).getTime();

    const validTo = new Date(
        record.metadata.validTo
    ).getTime();

    const now = Date.now();

    if (
        !Number.isFinite(validFrom) ||
        !Number.isFinite(validTo) ||
        validFrom >= validTo
    ) {
        fail("FISCAL_CERTIFICATE_RECORD_INVALID");
    }

    if (now < validFrom || now >= validTo) {
        fail("FISCAL_CERTIFICATE_OUTSIDE_VALIDITY");
    }
}

// =====================================
// VALIDAR INTEGRIDADE
// =====================================

function verifyIntegrity(expected, actual) {

    if (
        typeof actual?.fingerprint256 !== "string" ||
        !actual.fingerprint256 ||
        actual.fingerprint256 !== expected.fingerprint256 ||

        typeof actual.serialNumber !== "string" ||
        !actual.serialNumber ||
        actual.serialNumber !== expected.serialNumber
    ) {
        fail("FISCAL_CERTIFICATE_INTEGRITY_FAILED");
    }

    const expectedFrom =
        new Date(expected.validFrom).getTime();

    const expectedTo =
        new Date(expected.validTo).getTime();

    const actualFrom =
        new Date(actual.validFrom).getTime();

    const actualTo =
        new Date(actual.validTo).getTime();

    if (
        expectedFrom !== actualFrom ||
        expectedTo !== actualTo
    ) {
        fail("FISCAL_CERTIFICATE_INTEGRITY_FAILED");
    }
}

// =====================================
// CRIAR SERVICO DE ACESSO
// =====================================

function createCertificateAccess({

    connection,

    FiscalCertificate,

    FiscalSettings,

    decryptCertificate,

    inspectCertificate,

    env = process.env

}) {

    return async function withCertificate(
        inputStoreId,
        operation,
        expectedSnapshot = null
    ) {

        // ---------------------------------
        // VALIDAR PARAMETROS
        // ---------------------------------

        const storeId = normalizeStoreId(
            inputStoreId
        );

        if (typeof operation !== "function") {
            fail("FISCAL_OPERATION_INVALID");
        }

        assertApprovalEnvironment(
            connection,
            env
        );

        // ---------------------------------
        // RECUPERAR REGISTROS
        // ---------------------------------

        let issuer;
        let record;

        try {

            issuer = await FiscalSettings.findOne({
                store: storeId
            }).select(
                "store cnpj legalName tradeName " +
                "stateRegistration taxRegime " +
                "address updatedAt __v"
            );

            record = await FiscalCertificate.findOne({
                store: storeId,
                environment: ENVIRONMENT,
                certificateType: "A1"
            }).select("+encrypted");

        } catch {
            fail("FISCAL_CERTIFICATE_LOOKUP_FAILED");
        }

        const issuerCnpj = validateIssuer(
            issuer,
            storeId
        );

        validateRecord(record, storeId);

        // Confirmar a versao dos registros
        // efetivamente utilizados na operacao.

        if (expectedSnapshot !== null) {

            const {
                createVerificationSnapshot
            } = require("./verificationSnapshot");

            const actualSnapshot =
                createVerificationSnapshot({

                    issuer,

                    certificate: record
                });

            if (

                expectedSnapshot.storeId !==
                    actualSnapshot.storeId ||

                expectedSnapshot.issuerRevision !==
                    actualSnapshot.issuerRevision ||

                expectedSnapshot.certificateRevision !==
                    actualSnapshot.certificateRevision
            ) {
                fail("FISCAL_SNAPSHOT_CHANGED");
            }
        }

        // Conferir novamente o ambiente apos
        // as consultas assincronas.

        assertApprovalEnvironment(
            connection,
            env
        );

        // ---------------------------------
        // RECUPERAR MATERIAL CRIPTOGRAFICO
        // ---------------------------------

        let material = null;
        let access = null;

        try {

            try {

                material = decryptCertificate({

                    storeId,

                    encrypted: {

                        version:
                            record.encrypted.version,

                        algorithm:
                            record.encrypted.algorithm,

                        iv: Buffer.from(
                            record.encrypted.iv
                        ),

                        authTag: Buffer.from(
                            record.encrypted.authTag
                        ),

                        ciphertext: Buffer.from(
                            record.encrypted.ciphertext
                        )
                    }
                });

            } catch {
                fail("FISCAL_CERTIFICATE_DECRYPTION_FAILED");
            }

            if (
                !Buffer.isBuffer(material?.pfx) ||
                !material.pfx.length ||
                typeof material.password !== "string" ||
                !material.password.length
            ) {
                fail("FISCAL_CERTIFICATE_MATERIAL_INVALID");
            }

            // ---------------------------------
            // INSPECIONAR CERTIFICADO
            // ---------------------------------

            let metadata;

            try {

                metadata = inspectCertificate(
                    material.pfx,
                    material.password
                );

            } catch {
                fail("FISCAL_CERTIFICATE_INSPECTION_FAILED");
            }

            verifyIntegrity(
                record.metadata,
                metadata
            );

            // ---------------------------------
            // CONFIRMAR AMBIENTE
            // ---------------------------------

            assertApprovalEnvironment(
                connection,
                env
            );

            // ---------------------------------
            // ACESSO TEMPORARIO
            // ---------------------------------

            access = {

                storeId,

                issuerCnpj,

                serialNumber:
                    metadata.serialNumber,

                pfx:
                    material.pfx,

                password:
                    material.password
            };

            // A operacao deve ser interna,
            // confiavel e retornar apenas
            // resultados sem dados secretos.

            try {

                return await operation(access);

            } catch {
                fail("FISCAL_CERTIFICATE_OPERATION_FAILED");
            }

        } finally {

            // ---------------------------------
            // LIMPAR MATERIAL SENSIVEL
            // ---------------------------------

            if (Buffer.isBuffer(material?.pfx)) {
                material.pfx.fill(0);
            }

            if (material) {
                material.password = null;
                material.pfx = null;
            }

            if (access) {
                access.password = null;
                access.pfx = null;
            }
        }
    };
}

// =====================================
// SERVICO COM DEPENDENCIAS REAIS
// =====================================

async function withFiscalCertificate(
    storeId,
    operation,
    expectedSnapshot = null
) {

    const mongoose = require("mongoose");

    const FiscalCertificate = require(
        "../../models/fiscalCertificates"
    );

    const FiscalSettings = require(
        "../../models/fiscalSettings"
    );

    const {
        decryptCertificate,
        inspectCertificate
    } = require(
        "../../utils/fiscalCertificateVault"
    );

    const access = createCertificateAccess({

        connection: mongoose.connection,

        FiscalCertificate,

        FiscalSettings,

        decryptCertificate,

        inspectCertificate
    });

    return access(
        storeId,
        operation,
        expectedSnapshot
    );
}

// =====================================
// EXPORTAR
// =====================================

module.exports = {

    createCertificateAccess,

    withFiscalCertificate
};

"use strict";

const {

    validateFreshSecurityEvidence,

    serializeSecurityEvidence

} = require("./verificationSecurityEvidence");

// =====================================
// NORMALIZAR EVIDENCIA DO MONGODB
// =====================================

function readSecurityEvidence(record) {

    const value = record.securityEvidence;

    const evidence =

        typeof value?.toObject === "function"

            ? value.toObject()

            : value;

    if (

        record.kind !== "automatic" ||

        record.outcome === "error"

    ) {

        return null;
    }

    return serializeSecurityEvidence(

        evidence,

        {
            createdAt: record.createdAt
        }
    );
}

const {
    isApprovalEnvironment
} = require("../../config/environment");

const {
    createVerificationSnapshot
} = require("./verificationSnapshot");

// =====================================
// CONFIGURACOES
// =====================================

const MANUAL_KINDS = Object.freeze({

    registration_cisc: {
        environment: null,
        documentModel: null
    },

    credential_homologation_ccc: {
        environment: "homologation",
        documentModel: 65
    },

    credential_production_ccc: {
        environment: "production",
        documentModel: 65
    }
});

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

    if (
        typeof value !== "string" ||
        !/^[a-f0-9]{24}$/i.test(value)
    ) {
        fail("FISCAL_AUDIT_ID_INVALID");
    }

    return value.toLowerCase();
}

function normalizeEvidenceDate(value) {

    if (typeof value !== "string") {
        fail("FISCAL_AUDIT_EVIDENCE_DATE_INVALID");
    }

    const date = new Date(value);

    if (
        !Number.isFinite(date.getTime()) ||
        date.toISOString() !== value ||
        date.getTime() > Date.now()
    ) {
        fail("FISCAL_AUDIT_EVIDENCE_DATE_INVALID");
    }

    return date;
}

function sameSnapshot(first, second) {

    return Boolean(

        first &&
        second &&

        first.storeId === second.storeId &&

        first.issuerRevision ===
            second.issuerRevision &&

        first.certificateRevision ===
            second.certificateRevision
    );
}

// =====================================
// SERIALIZAR RESULTADO DA AUDITORIA
// =====================================

function serializeAudit(record) {

    return {

        id: String(record._id),

        storeId: String(record.store),

        performedBy: String(record.performedBy),

        kind: record.kind,

        outcome: record.outcome,

        issuerRevision: record.issuerRevision,

        certificateRevision:
            record.certificateRevision ?? null,

        environment:
            record.environment ?? null,

        documentModel:
            record.documentModel ?? null,

        ownershipVerified:
            record.ownershipVerified ?? null,

        serviceCode:
            record.serviceCode ?? null,

        failureCode:
            record.failureCode ?? null,

        securityEvidence:
            readSecurityEvidence(record),

        evidenceAt:
            record.evidenceAt ?? null,

        createdAt:
            record.createdAt,

        emissionEnabled: false
    };
}

// =====================================
// INTERPRETAR VERIFICACAO AUTOMATICA
// =====================================

function automaticOutcome(result) {

    if (
        !result ||
        result.environment !== "homologation" ||
        result.documentModel !== 65 ||
        result.emissionEnabled !== false
    ) {
        fail("FISCAL_AUDIT_RESULT_INVALID");
    }

    if (
        result.ownershipVerified === false &&
        result.serviceOperational === false &&
        result.serviceStatus === null
    ) {

        return {
            outcome: "ownership_mismatch",
            ownershipVerified: false,
            serviceCode: null,
            failureCode: null
        };
    }

    const status = result.serviceStatus;

    if (
        result.ownershipVerified !== true ||
        !status ||
        status.tpAmb !== 2 ||
        status.cUF !== 33 ||
        !Number.isInteger(status.cStat) ||
        status.cStat < 100 ||
        status.cStat > 999 ||
        result.serviceOperational !==
            (status.cStat === 107)
    ) {
        fail("FISCAL_AUDIT_RESULT_INVALID");
    }

    return {

        outcome:
            status.cStat === 107
                ? "passed"
                : "service_unavailable",

        ownershipVerified: true,

        serviceCode: status.cStat,

        failureCode: null
    };
}

function failedOutcome(code) {

    return {

        securityEvidence: null,

        outcome: "error",

        ownershipVerified: null,

        serviceCode: null,

        failureCode:
            code === "FISCAL_SNAPSHOT_CHANGED"
                ? "snapshot_changed"
                : "execution_failed"
    };
}

// =====================================
// CRIAR SERVICO DE AUDITORIA
// =====================================

function createVerificationAuditService({

    guard,

    authorize,

    readSnapshot,

    verify,

    append

}) {

    let busy = false;

    async function checkOwner(actorId, storeId) {

        guard();

        if (!(await authorize(actorId, storeId))) {
            fail("FISCAL_AUDIT_FORBIDDEN");
        }

        guard();
    }

    // ---------------------------------
    // VERIFICACAO AUTOMATICA
    // ---------------------------------

    async function runAutomatic({
        storeId,
        actorId
    }) {

        storeId = normalizeId(storeId);
        actorId = normalizeId(actorId);

        guard();

        if (busy) {
            fail("FISCAL_AUDIT_BUSY");
        }

        busy = true;

        try {

            await checkOwner(actorId, storeId);

            const before =
                await readSnapshot(storeId, true);

            if (!before.certificateRevision) {
                fail("FISCAL_CERTIFICATE_NOT_FOUND");
            }

            guard();

            let outcome;

            try {

                const result = await verify(
                    storeId,
                    before
                );

                const securityEvidence =
                    serializeSecurityEvidence(

                        result?.securityEvidence,

                        {
                            createdAt: new Date()
                        }
                    );

                if (

                    !validateFreshSecurityEvidence(

                        securityEvidence,

                        {
                            createdAt: new Date()
                        }
                    )

                ) {

                    fail(
                        "FISCAL_SECURITY_EVIDENCE_INVALID"
                    );
                }

                outcome = {

                    ...automaticOutcome(result),

                    securityEvidence
                };

            } catch (error) {

                if (
                    error.code ===
                    "FISCAL_VERIFICATION_BUSY"
                ) {
                    throw error;
                }

                outcome = failedOutcome(error.code);
            }

            // Conferir novamente o cadastro.
            // Nunca aprovar uma versao divergente.

            try {

                const after =
                    await readSnapshot(storeId, true);

                if (!sameSnapshot(before, after)) {

                    outcome = failedOutcome(
                        "FISCAL_SNAPSHOT_CHANGED"
                    );
                }

            } catch {

                outcome = failedOutcome(
                    "FISCAL_SNAPSHOT_CHANGED"
                );
            }

            await checkOwner(actorId, storeId);

            const record = await append({

                store: storeId,

                performedBy: actorId,

                kind: "automatic",

                issuerRevision:
                    before.issuerRevision,

                certificateRevision:
                    before.certificateRevision,

                environment: "homologation",

                documentModel: 65,

                ...outcome
            });

            return serializeAudit(record);

        } finally {

            busy = false;
        }
    }

    // ---------------------------------
    // CONFERENCIA MANUAL
    // ---------------------------------

    async function recordManual(input) {

        const allowed = [
            "storeId",
            "actorId",
            "kind",
            "outcome",
            "evidenceAt",
            "expectedIssuerRevision"
        ];

        if (
            !input ||
            typeof input !== "object" ||
            Array.isArray(input) ||
            Object.keys(input).some(
                key => !allowed.includes(key)
            )
        ) {
            fail("FISCAL_AUDIT_INPUT_INVALID");
        }

        const storeId =
            normalizeId(input.storeId);

        const actorId =
            normalizeId(input.actorId);

        if (
            !Object.hasOwn(
                MANUAL_KINDS,
                input.kind
            ) ||

            !["confirmed", "not_confirmed"].includes(
                input.outcome
            ) ||

            typeof input.expectedIssuerRevision !== "string" ||

            !/^[a-f0-9]{64}$/.test(
                input.expectedIssuerRevision
            )
        ) {
            fail("FISCAL_AUDIT_INPUT_INVALID");
        }

        const evidenceAt =
            normalizeEvidenceDate(input.evidenceAt);

        await checkOwner(actorId, storeId);

        const snapshot =
            await readSnapshot(storeId, false);

        if (
            snapshot.issuerRevision !==
            input.expectedIssuerRevision
        ) {
            fail("FISCAL_SNAPSHOT_CHANGED");
        }

        await checkOwner(actorId, storeId);

        const record = await append({

            store: storeId,

            performedBy: actorId,

            kind: input.kind,

            outcome: input.outcome,

            issuerRevision:
                snapshot.issuerRevision,

            certificateRevision: null,

            evidenceAt,

            ...MANUAL_KINDS[input.kind]
        });

        return serializeAudit(record);
    }

    return Object.freeze({

        runAutomatic,

        recordManual
    });
}

// =====================================
// DEPENDENCIAS REAIS
// =====================================

const mongoose = require("mongoose");

const User = require("../../models/users");
const Store = require("../../models/stores");

const FiscalSettings = require(
    "../../models/fiscalSettings"
);

const FiscalCertificate = require(
    "../../models/fiscalCertificates"
);

const FiscalVerificationAudit = require(
    "../../models/fiscalVerificationAudits"
);

const {
    verifyFiscalStore
} = require("./fiscalVerification");

function guard() {

    if (
        !isApprovalEnvironment(
            mongoose.connection,
            "FISCAL_CERTIFICATE_TEST_ENABLED"
        )
    ) {
        fail("FISCAL_APPROVAL_ENVIRONMENT_REQUIRED");
    }
}

async function authorize(actorId, storeId) {

    guard();

    const user = await User.exists({

        _id: actorId,

        role: "owner",

        active: true
    });

    if (!user) {
        return false;
    }

    guard();

    return Boolean(

        await Store.exists({

            _id: storeId,

            active: true,

            owners: actorId
        })
    );
}

async function readSnapshot(
    storeId,
    includeCertificate
) {

    guard();

    const issuer = await FiscalSettings.findOne({

        store: storeId

    }).lean();

    if (!issuer) {
        fail("FISCAL_ISSUER_NOT_FOUND");
    }

    let certificate = null;

    if (includeCertificate) {

        certificate =
            await FiscalCertificate.findOne({

                store: storeId,

                environment: "homologation",

                certificateType: "A1"

            }).select(

                "store environment certificateType " +
                "metadata status updatedAt __v"

            ).lean();

        if (!certificate) {
            fail("FISCAL_CERTIFICATE_NOT_FOUND");
        }
    }

    guard();

    return {

        ...createVerificationSnapshot({

            issuer,

            certificate
        }),

        certificateValidity: certificate

            ? {

                status: certificate.status,

                validFrom:
                    certificate.metadata?.validFrom,

                validTo:
                    certificate.metadata?.validTo
            }

            : null
    };
}

// =====================================
// PERSISTENCIA SOMENTE POR INSERCAO
// =====================================

let indexPromise = null;

async function append(data) {

    guard();

    if (

        data.kind === "automatic" &&

        data.outcome !== "error" &&

        !validateFreshSecurityEvidence(

            data.securityEvidence,

            {
                createdAt: new Date()
            }
        )
    ) {

        fail(
            "FISCAL_SECURITY_EVIDENCE_INVALID"
        );
    }

    if (

        (
            data.kind !== "automatic" ||

            data.outcome === "error"
        ) &&

        data.securityEvidence != null

    ) {

        fail(
            "FISCAL_SECURITY_EVIDENCE_INVALID"
        );
    }

    if (!indexPromise) {

        indexPromise =
            FiscalVerificationAudit.createIndexes()
                .catch(() => {

                    indexPromise = null;

                    fail("FISCAL_AUDIT_INDEX_FAILED");
                });
    }

    await indexPromise;

    guard();

    try {

        return await FiscalVerificationAudit.create(
            data
        );

    } catch {

        fail("FISCAL_AUDIT_PERSISTENCE_FAILED");
    }
}

// =====================================
// SERVICO DEFINITIVO
// =====================================

const fiscalVerificationAudit =
    createVerificationAuditService({

        guard,

        authorize,

        readSnapshot,

        verify: verifyFiscalStore,

        append
    });

module.exports = {

    createVerificationAuditService,

    fiscalVerificationAudit,

    readSnapshot,

    serializeAudit
};

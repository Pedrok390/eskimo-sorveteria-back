"use strict";

const mongoose = require("mongoose");

const {

    validateSecurityEvidence,

    validateFreshSecurityEvidence

} = require(
    "../services/fiscal/verificationSecurityEvidence"
);

// =====================================
// EVIDENCIA DE SEGURANCA DO CERTIFICADO
// =====================================

const securityEvidenceSchema =
    new mongoose.Schema({

        policyVersion: {

            type: Number,

            required: true,

            immutable: true
        },

        chainVerified: {

            type: Boolean,

            required: true,

            immutable: true
        },

        revocationVerified: {

            type: Boolean,

            required: true,

            immutable: true
        },

        officialRootMatched: {

            type: Boolean,

            required: true,

            immutable: true
        },

        rootVersion: {

            type: String,

            required: true,

            immutable: true
        },

        rootFingerprint256: {

            type: String,

            match: /^[A-F0-9]{64}$/,

            required: true,

            immutable: true
        },

        chainElements: {

            type: Number,

            min: 2,

            required: true,

            immutable: true
        },

        revocationMode: {

            type: String,

            enum: ["Online"],

            required: true,

            immutable: true
        },

        checkedAt: {

            type: Date,

            required: true,

            immutable: true
        }

    }, {

        _id: false,

        id: false,

        strict: "throw"
    });

// =====================================
// TIPOS DE VERIFICACAO
// =====================================

const KINDS = [

    "automatic",

    "registration_cisc",

    "credential_homologation_ccc",

    "credential_production_ccc"
];

const OUTCOMES = [

    "passed",

    "ownership_mismatch",

    "service_unavailable",

    "error",

    "confirmed",

    "not_confirmed"
];

const FAILURE_CODES = [

    "execution_failed",

    "snapshot_changed"
];

// =====================================
// REGISTRO DE AUDITORIA
// =====================================

const fiscalVerificationAuditSchema =
    new mongoose.Schema({

        store: {

            type: mongoose.Schema.Types.ObjectId,

            ref: "Store",

            required: true,

            immutable: true
        },

        performedBy: {

            type: mongoose.Schema.Types.ObjectId,

            ref: "User",

            required: true,

            immutable: true
        },

        kind: {

            type: String,

            enum: KINDS,

            required: true,

            immutable: true
        },

        outcome: {

            type: String,

            enum: OUTCOMES,

            required: true,

            immutable: true
        },

        issuerRevision: {

            type: String,

            required: true,

            match: /^[a-f0-9]{64}$/,

            immutable: true
        },

        certificateRevision: {

            type: String,

            default: null,

            match: /^[a-f0-9]{64}$/,

            immutable: true
        },

        // Modelo e ambiente da operacao
        // automatica, quando aplicaveis.

        environment: {

            type: String,

            enum: ["homologation", "production"],

            default: null,

            immutable: true
        },

        documentModel: {

            type: Number,

            enum: [65],

            default: null,

            immutable: true
        },

        ownershipVerified: {

            type: Boolean,

            default: null,

            immutable: true
        },

        serviceCode: {

            type: Number,

            min: 100,

            max: 999,

            validate: value =>
                value === null || Number.isInteger(value),

            default: null,

            immutable: true
        },

        failureCode: {

            type: String,

            enum: FAILURE_CODES,

            default: null,

            immutable: true
        },

        securityEvidence: {

            type: securityEvidenceSchema,

            default: null,

            immutable: true
        },

        evidenceAt: {

            type: Date,

            default: null,

            immutable: true
        },

        createdAt: {

            type: Date,

            default: Date.now,

            required: true,

            immutable: true
        }

    }, {

        strict: "throw",

        versionKey: false
    });

// =====================================
// VALIDAR COERENCIA DA VERIFICACAO
// =====================================

fiscalVerificationAuditSchema.pre(

    "validate",

    function () {

        const invalid = () => {

            this.invalidate(

                "outcome",

                "Resultado fiscal inconsistente."
            );
        };

        // Registros historicos sem evidencia
        // permanecem legiveis.
        //
        // Quando presente, a evidencia deve ser
        // valida e pertencer a uma verificacao
        // automatica concluida.

        // =================================
        // EXIGIR EVIDENCIA EM NOVOS REGISTROS
        // =================================

        if (

            this.isNew &&

            this.kind === "automatic" &&

            this.outcome !== "error" &&

            this.securityEvidence == null

        ) {

            this.invalidate(

                "securityEvidence",

                "Nova verificacao automatica exige evidencia de seguranca."
            );

            return;
        }

        if (this.securityEvidence != null) {

            const securityValidator =

                this.isNew

                    ? validateFreshSecurityEvidence

                    : validateSecurityEvidence;

            const evidence =
                this.securityEvidence.toObject();

            if (

                this.kind !== "automatic" ||

                this.outcome === "error" ||

                !securityValidator(

                    evidence,

                    {
                        createdAt: this.createdAt
                    }
                )
            ) {

                this.invalidate(

                    "securityEvidence",

                    "Evidencia de seguranca inconsistente."
                );

                return;
            }
        }

        if (this.kind === "automatic") {

            if (
                !this.certificateRevision ||

                this.environment !== "homologation" ||

                this.documentModel !== 65 ||

                this.evidenceAt !== null
            ) {
                invalid();
                return;
            }

            switch (this.outcome) {

                case "passed":

                    if (
                        this.ownershipVerified !== true ||

                        this.serviceCode !== 107 ||

                        this.failureCode !== null
                    ) {
                        invalid();
                    }

                    break;

                case "ownership_mismatch":

                    if (
                        this.ownershipVerified !== false ||

                        this.serviceCode !== null ||

                        this.failureCode !== null
                    ) {
                        invalid();
                    }

                    break;

                case "service_unavailable":

                    if (
                        this.ownershipVerified !== true ||

                        !Number.isInteger(this.serviceCode) ||

                        this.serviceCode === 107 ||

                        this.failureCode !== null
                    ) {
                        invalid();
                    }

                    break;

                case "error":

                    if (
                        !this.failureCode ||

                        this.ownershipVerified !== null ||

                        this.serviceCode !== null
                    ) {
                        invalid();
                    }

                    break;

                default:

                    invalid();
            }

            return;
        }

        // =================================
        // CONFERENCIAS MANUAIS
        // =================================

        if (
            !["confirmed", "not_confirmed"].includes(
                this.outcome
            ) ||

            this.certificateRevision !== null ||

            this.ownershipVerified !== null ||

            this.serviceCode !== null ||

            this.failureCode !== null ||

            !this.evidenceAt ||

            this.evidenceAt > this.createdAt
        ) {
            invalid();
            return;
        }

        switch (this.kind) {

            case "registration_cisc":

                if (
                    this.environment !== null ||

                    this.documentModel !== null
                ) {
                    invalid();
                }

                break;

            case "credential_homologation_ccc":

                if (
                    this.environment !== "homologation" ||

                    this.documentModel !== 65
                ) {
                    invalid();
                }

                break;

            case "credential_production_ccc":

                if (
                    this.environment !== "production" ||

                    this.documentModel !== 65
                ) {
                    invalid();
                }

                break;

            default:

                invalid();
        }
    }
);

// =====================================
// INDICES DO HISTORICO
// =====================================

fiscalVerificationAuditSchema.index({

    store: 1,

    kind: 1,

    createdAt: -1,

    _id: -1

}, {

    name: "fiscal_verification_history"
});

// =====================================
// EXPORTAR MODELO
// =====================================

module.exports = mongoose.model(

    "FiscalVerificationAudit",

    fiscalVerificationAuditSchema
);

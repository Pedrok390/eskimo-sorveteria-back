const mongoose = require("mongoose");

// =====================================
// METADADOS DO CERTIFICADO
// =====================================

const certificateMetadataSchema = new mongoose.Schema(
    {
        subject: {
            type: String,
            required: true
        },

        issuer: {
            type: String,
            required: true
        },

        serialNumber: {
            type: String,
            required: true
        },

        fingerprint256: {
            type: String,
            required: true
        },

        validFrom: {
            type: Date,
            required: true
        },

        validTo: {
            type: Date,
            required: true
        }
    },

    {
        _id: false
    }
);

// =====================================
// CONTEÚDO CRIPTOGRAFADO
// =====================================

const encryptedCertificateSchema = new mongoose.Schema(
    {
        version: {
            type: Number,
            enum: [1],
            required: true
        },

        algorithm: {
            type: String,
            enum: ["aes-256-gcm"],
            required: true
        },

        iv: {
            type: Buffer,
            required: true
        },

        authTag: {
            type: Buffer,
            required: true
        },

        ciphertext: {
            type: Buffer,
            required: true
        }
    },

    {
        _id: false
    }
);

// =====================================
// CERTIFICADO FISCAL DA UNIDADE
// =====================================

const fiscalCertificateSchema = new mongoose.Schema(
    {
        store: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Store",
            required: true
        },

        environment: {
            type: String,
            enum: ["homologation"],
            default: "homologation",
            required: true
        },

        certificateType: {
            type: String,
            enum: ["A1"],
            default: "A1",
            required: true
        },

        metadata: {
            type: certificateMetadataSchema,
            required: true
        },

        encrypted: {
            type: encryptedCertificateSchema,
            required: true,
            select: false
        },

        status: {
            type: String,

            enum: [
                "pending_verification",
                "verified",
                "revoked",
                "disabled"
            ],

            default: "pending_verification",
            required: true
        },

        createdBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true
        },

        updatedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true
        }
    },

    {
        timestamps: true,

        strict: "throw",

        toJSON: {
            transform(doc, result) {
                delete result.encrypted;
                return result;
            }
        },

        toObject: {
            transform(doc, result) {
                delete result.encrypted;
                return result;
            }
        }
    }
);

// =====================================
// UM CERTIFICADO POR UNIDADE E AMBIENTE
// =====================================

fiscalCertificateSchema.index(
    {
        store: 1,
        environment: 1
    },

    {
        unique: true,
        name: "fiscal_certificate_store_environment_unique"
    }
);

module.exports = mongoose.model(
    "FiscalCertificate",
    fiscalCertificateSchema
);
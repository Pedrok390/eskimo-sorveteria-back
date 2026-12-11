const mongoose = require("mongoose");

const ObjectId =
    mongoose.Schema.Types.ObjectId;

const factoryTemplateSchema =
    new mongoose.Schema(
        {
            store: {
                type: ObjectId,
                ref: "Store",
                required: true,
                immutable: true
            },

            supplier: {
                type: ObjectId,
                ref: "Supplier",
                required: true,
                immutable: true
            },

            // =====================================
            // VERSIONAMENTO
            // =====================================

            version: {
                type: Number,
                required: true,
                min: 1,
                validate: Number.isSafeInteger,
                immutable: true
            },

            status: {
                type: String,

                enum: [
                    "draft",
                    "active",
                    "archived"
                ],

                default: "draft",
                required: true
            },

            // =====================================
            // ARQUIVO ORIGINAL
            // =====================================

            originalFilename: {
                type: String,
                required: true,
                maxlength: 255,
                immutable: true
            },

            sha256: {
                type: String,
                required: true,
                match: /^[a-f0-9]{64}$/,
                immutable: true
            },

            fileSize: {
                type: Number,
                required: true,
                min: 1,
                max: 5 * 1024 * 1024,
                validate: Number.isSafeInteger,
                immutable: true
            },

            xlsx: {
                type: Buffer,
                required: true,
                select: false,
                immutable: true
            },

            // =====================================
            // XML GERADO
            // =====================================

            xml: {
                type: String,
                required: true,
                select: false,
                immutable: true
            },

            xmlSha256: {
                type: String,
                required: true,
                match: /^[a-f0-9]{64}$/,
                immutable: true
            },

            xmlSize: {
                type: Number,
                required: true,
                min: 1,
                validate: Number.isSafeInteger,
                immutable: true
            },

            // =====================================
            // PRODUTOS E DADOS DO MODELO
            // =====================================

            metadata: {
                type: mongoose.Schema.Types.Mixed,
                required: true,
                immutable: true
            },

            // =====================================
            // RESPONSAVEIS
            // =====================================

            importedBy: {
                type: ObjectId,
                ref: "User",
                required: true,
                immutable: true
            },

            activatedAt: {
                type: Date,
                default: null
            },

            activatedBy: {
                type: ObjectId,
                ref: "User",
                default: null
            }
        },

        {
            timestamps: true
        }
    );

// =====================================
// IMPEDIR ARQUIVOS DUPLICADOS
// =====================================

factoryTemplateSchema.index(
    {
        store: 1,
        supplier: 1,
        sha256: 1
    },

    {
        unique: true,
        name: "factory_template_hash_unique"
    }
);

// =====================================
// IMPEDIR VERSOES DUPLICADAS
// =====================================

factoryTemplateSchema.index(
    {
        store: 1,
        supplier: 1,
        version: -1
    },

    {
        unique: true,
        name: "factory_template_version_unique"
    }
);

// =====================================
// SOMENTE UM MODELO ATIVO
// =====================================

factoryTemplateSchema.index(
    {
        store: 1,
        supplier: 1,
        status: 1
    },

    {
        unique: true,

        partialFilterExpression: {
            status: "active"
        },

        name: "factory_template_active_unique"
    }
);

module.exports = mongoose.model(
    "FactoryTemplate",
    factoryTemplateSchema
);

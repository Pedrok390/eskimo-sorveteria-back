
const mongoose = require("mongoose");

// =====================================
// ENDEREÇO FISCAL
// =====================================

const fiscalAddressSchema = new mongoose.Schema(
    {
        street: {
            type: String,
            required: true,
            trim: true,
            minlength: 2,
            maxlength: 60
        },

        number: {
            type: String,
            required: true,
            trim: true,
            maxlength: 60
        },

        complement: {
            type: String,
            trim: true,
            maxlength: 60,
            default: ""
        },

        neighborhood: {
            type: String,
            required: true,
            trim: true,
            minlength: 2,
            maxlength: 60
        },

        city: {
            type: String,
            required: true,
            trim: true,
            minlength: 2,
            maxlength: 60
        },

        cityCode: {
            type: String,
            required: true,
            match: /^33[0-9]{5}$/
        },

        state: {
            type: String,
            enum: ["RJ"],
            default: "RJ",
            required: true
        },

        zipCode: {
            type: String,
            required: true,
            match: /^[0-9]{8}$/
        }
    },

    {
        _id: false
    }
);

// =====================================
// CONFIGURAÇÕES FISCAIS DA UNIDADE
// =====================================

const fiscalSettingsSchema = new mongoose.Schema(
    {
        store: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Store",
            required: true
        },

        // =====================================
        // IDENTIFICAÇÃO DO EMITENTE
        // =====================================

        legalName: {
            type: String,
            required: true,
            trim: true,
            minlength: 2,
            maxlength: 60
        },

        tradeName: {
            type: String,
            trim: true,
            maxlength: 60,
            default: ""
        },

        // Compatibilidade com CNPJ numérico
        // e com o novo formato alfanumérico.

        cnpj: {
            type: String,
            required: true,
            uppercase: true,
            trim: true,
            match: /^[A-Z0-9]{12}[0-9]{2}$/
        },

        stateRegistration: {
            type: String,
            required: true,
            match: /^[0-9]{8}$/
        },

        // =====================================
        // REGIME TRIBUTÁRIO
        // =====================================

        taxRegime: {
            type: Number,

            enum: [1, 2, 3, 4],

            required: true
        },

        // =====================================
        // ENDEREÇO DO ESTABELECIMENTO
        // =====================================

        address: {
            type: fiscalAddressSchema,
            required: true
        },

        // =====================================
        // AUDITORIA
        // =====================================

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

        strict: "throw"
    }
);

// =====================================
// UMA CONFIGURAÇÃO POR UNIDADE
// =====================================

fiscalSettingsSchema.index(
    {
        store: 1
    },

    {
        unique: true,
        name: "fiscal_settings_store_unique"
    }
);

module.exports = mongoose.model(
    "FiscalSettings",
    fiscalSettingsSchema
);

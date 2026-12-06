
const mongoose = require("mongoose");

const promotionSchema = new mongoose.Schema(
    {
        promotionalPrice: {
            type: Number,
            default: null,
            min: 0
        },

        minimumQuantity: {
            type: Number,
            default: 0,
            min: 0,
            validate: Number.isSafeInteger
        }
    },
    { _id: false }
);

const commercialSchema = new mongoose.Schema(
    {
        price: {
            type: Number,
            default: null,
            min: 0
        },

        costPrice: {
            type: Number,
            default: null,
            min: 0
        },

        minimumStock: {
            type: Number,
            default: null,
            min: 0,
            validate: {
                validator: value =>
                    value == null ||
                    Number.isSafeInteger(value),

                message: "Estoque mínimo inválido"
            }
        }
    },
    { _id: false }
);

const storeCategorySchema = new mongoose.Schema(
    {
        store: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Store",
            required: true
        },

        category: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Category",
            required: true
        },

        description: {
            type: String,
            trim: true,
            maxlength: 500,
            default: ""
        },

        sortOrder: {
            type: Number,
            min: 0,
            max: 9999,
            default: 0,
            validate: Number.isSafeInteger
        },

        promotion: {
            type: promotionSchema,
            default: () => ({})
        },

        // Valores comerciais padrão da unidade.
        commercial: {
            type: commercialSchema,
            default: () => ({})
        },

        // Controle de alterações simultâneas.
        commercialRevision: {
            type: Number,
            default: 0,
            min: 0,
            validate: Number.isSafeInteger
        }
    },
    {
        timestamps: true
    }
);

storeCategorySchema.index(
    { store: 1, category: 1 },
    { unique: true }
);

module.exports = mongoose.model(
    "StoreCategory",
    storeCategorySchema
);

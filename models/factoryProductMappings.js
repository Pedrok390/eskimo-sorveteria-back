const mongoose = require("mongoose");

const ObjectId = mongoose.Schema.Types.ObjectId;

const mappingSchema = new mongoose.Schema(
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

        factoryCode: {
            type: String,
            required: true,
            immutable: true,
            match: /^\d{1,20}$/
        },

        product: {
            type: ObjectId,
            ref: "Product",
            required: true
        },

        storeProduct: {
            type: ObjectId,
            ref: "StoreProduct",
            required: true
        },

        stockUnitsPerCrate: {
            type: Number,
            required: true,
            min: 1,
            max: 100000,
            validate: Number.isSafeInteger
        },

        confirmedTemplate: {
            type: ObjectId,
            ref: "FactoryTemplate",
            required: true
        },

        confirmedDescription: {
            type: String,
            required: true,
            maxlength: 2000
        },

        confirmedUnitsPerCrate: {
            type: Number,
            required: true,
            min: 1,
            validate: Number.isSafeInteger
        },

        active: {
            type: Boolean,
            default: true
        },

        revision: {
            type: Number,
            default: 1,
            min: 1,
            validate: Number.isSafeInteger
        },

        createdBy: {
            type: ObjectId,
            ref: "User",
            required: true,
            immutable: true
        },

        confirmedBy: {
            type: ObjectId,
            ref: "User",
            required: true
        },

        confirmedAt: {
            type: Date,
            required: true
        },

        updatedBy: {
            type: ObjectId,
            ref: "User",
            required: true
        }
    },

    {
        timestamps: true
    }
);

// Cada código possui uma vinculação por
// fornecedor e unidade.

mappingSchema.index(
    {
        store: 1,
        supplier: 1,
        factoryCode: 1
    },
    {
        unique: true,
        name: "factory_mapping_unique"
    }
);

// Permitir que diferentes códigos sejam
// vinculados ao mesmo produto interno.

mappingSchema.index({
    store: 1,
    storeProduct: 1,
    active: 1
});

module.exports = mongoose.model(
    "FactoryProductMapping",
    mappingSchema
);

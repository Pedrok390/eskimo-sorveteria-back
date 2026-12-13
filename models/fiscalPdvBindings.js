"use strict";

const mongoose = require("mongoose");

const schema = new mongoose.Schema({

    store: {
        type: mongoose.Schema.Types.ObjectId,
        required: true,
        immutable: true
    },

    saleId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "PdvSale",
        required: true,
        immutable: true
    },

    orderId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Order",
        required: true,
        immutable: true
    },

    saleSnapshotHash: {
        type: String,
        required: true,
        match: /^[a-f0-9]{64}$/,
        immutable: true
    },

    issuerCnpj: {
        type: String,
        required: true,
        match: /^\d{14}$/,
        immutable: true
    },

    operationId: {
        type: String,
        required: true,
        immutable: true
    },

    issuedAt: {
        type: String,
        required: true,
        immutable: true
    },

    numericCode: {
        type: String,
        required: true,
        match: /^\d{8}$/,
        immutable: true
    },

    environment: {
        type: String,
        enum: ["homologation"],
        required: true,
        immutable: true
    },

    series: {
        type: Number,
        enum: [1],
        required: true,
        immutable: true
    },

    emissionType: {

        type: Number,

        enum: [1, 9],

        default: 1,

        immutable: true
    },

    contingencyContext: {

        type: mongoose.Schema.Types.Mixed,

        default: null,

        immutable: true,

        select: false
    },

    experimental: {
        type: Boolean,
        required: true,
        immutable: true,
        validate: value => value === true
    },

    emissionEnabled: {
        type: Boolean,
        default: false,
        immutable: true,
        validate: value => value === false
    }

}, {

    timestamps: true,
    strict: "throw",
    versionKey: false,

    writeConcern: {
        w: "majority",
        j: true
    }
});

schema.index(
    { store: 1, saleId: 1 },
    {
        unique: true,
        name: "fiscal_pdv_sale_unique"
    }
);

schema.index(
    { orderId: 1 },
    {
        unique: true,
        name: "fiscal_pdv_order_unique"
    }
);

schema.index(
    { operationId: 1 },
    {
        unique: true,
        name: "fiscal_pdv_operation_unique"
    }
);

module.exports = mongoose.model(
    "FiscalPdvBinding",
    schema
);

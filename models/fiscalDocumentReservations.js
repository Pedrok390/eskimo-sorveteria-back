"use strict";

const mongoose = require("mongoose");

const {
    isValidCnpj
} = require("../utils/validateCnpj");

// =====================================
// RESERVA DE NUMERACAO FISCAL
// =====================================

const schema = new mongoose.Schema({

    store: {

        type: mongoose.Schema.Types.ObjectId,

        ref: "Store",

        required: true,

        immutable: true
    },

    issuerCnpj: {

        type: String,

        required: true,

        immutable: true,

        match: /^\d{14}$/,

        validate: isValidCnpj
    },

    environment: {

        type: String,

        enum: ["homologation"],

        required: true,

        immutable: true
    },

    documentModel: {

        type: Number,

        enum: [65],

        required: true,

        immutable: true
    },

    series: {

        type: Number,

        min: 1,

        max: 889,

        required: true,

        immutable: true,

        validate: Number.isSafeInteger
    },

    number: {

        type: Number,

        min: 1,

        max: 999999999,

        required: true,

        immutable: true,

        validate: Number.isSafeInteger
    },

    operationId: {

        type: String,

        required: true,

        immutable: true,

        match:
            /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
    },

    operationHash: {

        type: String,

        required: true,

        immutable: true,

        match: /^[a-f0-9]{64}$/
    },

    status: {

        type: String,

        enum: ["reserved"],

        default: "reserved",

        required: true,

        immutable: true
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

    versionKey: false
});

// =====================================
// IMPEDIR DUPLICIDADE DE NUMERACAO
// =====================================

schema.index({

    issuerCnpj: 1,

    environment: 1,

    documentModel: 1,

    series: 1,

    number: 1

}, {

    unique: true,

    name: "fiscal_number_unique"
});

// =====================================
// IMPEDIR DUPLICIDADE DA OPERACAO
// =====================================

schema.index({

    store: 1,

    environment: 1,

    documentModel: 1,

    operationId: 1

}, {

    unique: true,

    name: "fiscal_operation_unique"
});

module.exports = mongoose.model(

    "FiscalDocumentReservation",

    schema
);

"use strict";

const mongoose = require("mongoose");

const schema = new mongoose.Schema({

    store: {

        type: mongoose.Schema.Types.ObjectId,

        ref: "Store",

        required: true,

        immutable: true
    },

    reservationId: {

        type: mongoose.Schema.Types.ObjectId,

        ref: "FiscalDocumentReservation",

        required: true,

        immutable: true
    },

    operationId: {

        type: String,

        required: true,

        immutable: true
    },

    operationHash: {

        type: String,

        required: true,

        match: /^[a-f0-9]{64}$/,

        immutable: true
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

    accessKey: {

        type: String,

        required: true,

        match: /^\d{44}$/,

        immutable: true
    },

    totalCents: {

        type: Number,

        min: 1,

        required: true,

        immutable: true,

        validate: Number.isSafeInteger
    },

    signedXml: {

        type: String,

        required: true,

        immutable: true,

        select: false,

        validate: value =>

            Buffer.byteLength(value, "utf8") <= 262144
    },

    xmlHash: {

        type: String,

        match: /^[a-f0-9]{64}$/,

        required: true,

        immutable: true
    },

    fingerprint256: {

        type: String,

        required: true,

        immutable: true,

        match: /^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/
    },

    signatureVerified: {

        type: Boolean,

        required: true,

        immutable: true,

        validate: value => value === true
    },

    schemaValidated: {

        type: Boolean,

        required: true,

        immutable: true,

        validate: value => value === true
    },

    qrCodePresent: {

        type: Boolean,

        required: true,

        immutable: true
    },

    status: {

        type: String,

        enum: ["signed_offline"],

        default: "signed_offline",

        immutable: true
    },

    authorized: {

        type: Boolean,

        default: false,

        immutable: true,

        validate: value => value === false
    },

    transmitted: {

        type: Boolean,

        default: false,

        immutable: true,

        validate: value => value === false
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

schema.index({

    reservationId: 1

}, {

    unique: true,

    name: "signed_reservation_unique"
});

schema.index({

    environment: 1,

    accessKey: 1

}, {

    unique: true,

    name: "signed_access_key_unique"
});

module.exports = mongoose.model(

    "FiscalSignedDocument",

    schema
);


"use strict";

const mongoose = require("mongoose");

const identifier = {

    type: mongoose.Schema.Types.ObjectId,

    required: true,

    immutable: true
};

const digest = {

    type: String,

    required: true,

    immutable: true,

    match: /^[a-f0-9]{64}$/
};

const schema = new mongoose.Schema({

    store: { ...identifier },

    documentId: { ...identifier },

    cancellationId: { ...identifier },

    actorId: { ...identifier },

    requestHash: { ...digest },

    originalResponseHash: { ...digest },

    recoveredXmlHash: { ...digest },

    accessKey: {

        type: String,

        required: true,

        immutable: true,

        match: /^\d{44}$/
    },

    protocol: {

        type: String,

        required: true,

        immutable: true,

        match: /^\d{15}$/
    },

    registeredAt: {

        type: String,

        required: true,

        immutable: true
    },

    previousStatus: {

        type: String,

        enum: ["unknown", "review_required"],

        required: true,

        immutable: true
    },

    recoveredXml: {

        type: String,

        required: true,

        immutable: true,

        select: false,

        validate: value =>
            Buffer.byteLength(value, "utf8") <= 524288
    },

    environment: {

        type: String,

        enum: ["homologation"],

        required: true,

        immutable: true
    },

    simulation: {

        type: Boolean,

        required: true,

        immutable: true,

        validate: value => value === true
    },

    cancelled: {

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
    }

}, {

    timestamps: {

        createdAt: true,

        updatedAt: false
    },

    autoCreate: false,

    autoIndex: false,

    strict: "throw",

    versionKey: false,

    writeConcern: {

        w: "majority",

        j: true
    }
});

schema.index({

    cancellationId: 1

}, {

    unique: true,

    name: "fiscal_cancellation_recovery_unique"
});

module.exports = {

    fiscalCancellationRecoverySchema: schema
};

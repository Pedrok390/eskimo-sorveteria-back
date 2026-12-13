"use strict";

const mongoose = require("mongoose");

const schema = new mongoose.Schema({

    store: {

        type: mongoose.Schema.Types.ObjectId,

        required: true,

        immutable: true
    },

    documentId: {

        type: mongoose.Schema.Types.ObjectId,

        ref: "FiscalSignedDocument",

        required: true,

        immutable: true
    },

    accessKey: {

        type: String,

        required: true,

        match: /^\d{44}$/,

        immutable: true
    },

    xmlHash: {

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

    status: {

        type: String,

        enum: [

            "awaiting_result",

            "unknown",

            "review_required",

            "authorized"
        ],

        default: "awaiting_result",

        required: true
    },

    cStat: {

        type: Number,

        min: 100,

        max: 999,

        default: null
    },

    protocol: {

        type: String,

        default: "",

        match: /^(?:|\d{15})$/
    },

    protocolXml: {

        type: String,

        default: "",

        select: false,

        validate: value =>

            Buffer.byteLength(value, "utf8") <= 524288
    },

    receivedAt: {

        type: String,

        default: ""
    },

    reason: {

        type: String,

        default: "",

        maxlength: 100
    },

    simulation: {

        type: Boolean,

        required: true,

        immutable: true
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

    documentId: 1

}, {

    unique: true,

    name: "fiscal_transmission_document_unique"
});

schema.index({

    environment: 1,

    accessKey: 1

}, {

    unique: true,

    name: "fiscal_transmission_key_unique"
});

schema.pre("validate", function () {

    if (this.status === "authorized") {

        if (
            this.cStat !== 100 ||
            !this.protocol ||
            !this.protocolXml ||
            !this.receivedAt
        ) {

            this.invalidate(
                "status",
                "Protocolo completo obrigatorio"
            );
        }
    }
});

module.exports = mongoose.model(

    "FiscalTransmissionAttempt",

    schema
);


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

    actorId: {

        type: mongoose.Schema.Types.ObjectId,

        required: true,

        immutable: true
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

    accessKey: {

        type: String,

        required: true,

        immutable: true,

        match: /^\d{44}$/
    },

    eventId: {

        type: String,

        required: true,

        immutable: true,

        match: /^ID110111\d{44}01$/
    },

    requestHash: {

        type: String,

        required: true,

        immutable: true,

        match: /^[a-f0-9]{64}$/
    },

    documentXmlHash: {

        type: String,

        required: true,

        immutable: true,

        match: /^[a-f0-9]{64}$/
    },

    authorizationProtocol: {

        type: String,

        required: true,

        immutable: true,

        match: /^\d{15}$/
    },

    justification: {

        type: String,

        required: true,

        immutable: true,

        minlength: 15,

        maxlength: 255,

        select: false
    },

    requestedAt: {

        type: String,

        required: true,

        immutable: true
    },

    merchandiseCirculated: {

        type: Boolean,

        required: true,

        immutable: true,

        validate: value => value === false
    },

    requestSnapshot: {

        type: mongoose.Schema.Types.Mixed,

        required: true,

        immutable: true,

        select: false
    },

    requestXml: {

        type: String,

        required: true,

        immutable: true,

        select: false,

        validate: value =>
            Buffer.byteLength(value, "utf8") <= 262144
    },

    requestXmlHash: {

        type: String,

        required: true,

        immutable: true,

        match: /^[a-f0-9]{64}$/
    },

    responseXml: {

        type: String,

        default: "",

        immutable: true,

        select: false,

        validate: value =>
            Buffer.byteLength(value, "utf8") <= 524288
    },

    responseHash: {

        type: String,

        required: true,

        immutable: true,

        match: /^[a-f0-9]{64}$/
    },

    status: {

        type: String,

        enum: [

            "simulated_cancelled",

            "unknown",

            "review_required"
        ],

        required: true,

        immutable: true
    },

    cStat: {

        type: Number,

        default: null,

        min: 100,

        max: 999,

        immutable: true
    },

    protocol: {

        type: String,

        default: "",

        immutable: true,

        match: /^(?:|\d{15})$/
    },

    registeredAt: {

        type: String,

        default: "",

        immutable: true
    },

    reason: {

        type: String,

        default: "",

        maxlength: 100,

        immutable: true
    },

    simulatedCancellation: {

        type: Boolean,

        required: true,

        immutable: true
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
    },

    automaticRetry: {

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

// =====================================
// PREVENIR DUPLICIDADE
// =====================================

schema.index({

    documentId: 1

}, {

    unique: true,

    name: "fiscal_cancellation_document_unique"
});

schema.index({

    environment: 1,

    accessKey: 1

}, {

    unique: true,

    name: "fiscal_cancellation_key_unique"
});

// =====================================
// VALIDAR RESULTADO DO CANCELAMENTO
// =====================================

schema.pre("validate", function () {

    const success =
        this.status === "simulated_cancelled";

    if (
        this.simulatedCancellation !== success
    ) {

        this.invalidate(
            "simulatedCancellation",
            "Estado de simulacao inconsistente"
        );
    }

    if (
        success &&

        (
            this.cStat !== 135 ||

            !this.protocol ||

            !this.registeredAt ||

            !this.responseXml
        )
    ) {

        this.invalidate(
            "status",
            "Protocolo de cancelamento obrigatorio"
        );
    }

    if (
        !success &&

        (
            this.protocol ||

            this.registeredAt
        )
    ) {

        this.invalidate(
            "status",
            "Resultado inconclusivo nao pode confirmar protocolo"
        );
    }
});

module.exports = {

    fiscalCancellationAttemptSchema: schema

};

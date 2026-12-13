
"use strict";

const mongoose = require("mongoose");

const immutable = {

    required: true,
    immutable: true
};

const objectId = {

    type: mongoose.Schema.Types.ObjectId,
    ...immutable
};

const hashField = {

    type: String,
    match: /^[a-f0-9]{64}$/,
    ...immutable
};

const schema = new mongoose.Schema({

    store: objectId,

    actorId: objectId,

    issuerCnpj: {

        type: String,
        match: /^\d{14}$/,
        ...immutable
    },

    environment: {

        type: String,
        enum: ["homologation"],
        ...immutable
    },

    documentModel: {

        type: Number,
        enum: [65],
        ...immutable
    },

    series: {

        type: Number,
        min: 1,
        max: 889,
        validate: Number.isSafeInteger,
        ...immutable
    },

    firstNumber: {

        type: Number,
        min: 1,
        max: 999999999,
        validate: Number.isSafeInteger,
        ...immutable
    },

    lastNumber: {

        type: Number,
        min: 1,
        max: 999999999,
        validate: Number.isSafeInteger,
        ...immutable
    },

    requestId: {

        type: String,
        match: /^ID\d{41}$/,
        ...immutable
    },

    requestHash: hashField,

    evidenceHash: hashField,

    responseHash: hashField,

    requestSnapshot: {

        type: mongoose.Schema.Types.Mixed,
        select: false,
        ...immutable
    },

    evidence: {

        type: mongoose.Schema.Types.Mixed,
        select: false,
        ...immutable
    },

    responseXml: {

        type: String,
        default: "",
        immutable: true,
        select: false,

        validate: value =>
            Buffer.byteLength(value, "utf8") <= 524288
    },

    status: {

        type: String,

        enum: [

            "unknown",
            "review_required",
            "simulated_invalidated"
        ],

        ...immutable
    },

    cStat: {

        type: Number,
        default: null,
        immutable: true
    },

    protocol: {

        type: String,
        default: "",
        immutable: true,
        match: /^(?:|\d{15}|\d{17})$/
    },

    receivedAt: {

        type: String,
        default: "",
        immutable: true
    },

    simulation: {

        type: Boolean,
        validate: value => value === true,
        ...immutable
    },

    invalidated: {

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

    timestamps: {

        createdAt: true,
        updatedAt: false
    },

    versionKey: false,
    strict: "throw",
    autoCreate: false,
    autoIndex: false
});

schema.index(

    { environment: 1, requestId: 1 },

    {

        unique: true,
        name: "fiscal_invalidation_request_unique"
    }
);

schema.pre("validate", function () {

    if (

        this.lastNumber < this.firstNumber ||

        this.lastNumber - this.firstNumber + 1 > 1000

    ) {

        this.invalidate(
            "lastNumber",
            "Faixa fiscal invalida"
        );
    }

    if (

        this.status === "simulated_invalidated" &&

        (

            this.cStat !== 102 ||

            !this.protocol ||

            !this.receivedAt
        )

    ) {

        this.invalidate(
            "status",
            "Protocolo simulado obrigatorio"
        );
    }
});

module.exports = {

    fiscalInvalidationAttemptSchema: schema
};

"use strict";

const mongoose = require("mongoose");

const schema = new mongoose.Schema({

    _id: {
        type: mongoose.Schema.Types.ObjectId,
        required: true
    },

    store: {
        type: mongoose.Schema.Types.ObjectId,
        required: true
    },

    merchantId: {
        type: String,
        required: true,
        immutable: true
    },

    quoteId: {
        type: String,
        required: true,
        immutable: true
    },

    provider: {
        type: String,
        enum: ["ifood"],
        default: "ifood",
        immutable: true
    },

    environment: {
        type: String,
        enum: ["test"],
        default: "test",
        immutable: true
    },

    status: {
        type: String,
        enum: [
            "dispatching",
            "accepted",
            "needs_review"
        ],
        required: true
    },

    payloadHash: {
        type: String,
        required: true,
        immutable: true
    },

    feeInCents: {
        type: Number,
        required: true,
        min: 0
    },

    dispatchStartedAt: {
        type: Date,
        required: true
    },

    providerOrderId: {
        type: String,
        default: null
    },

    trackingUrl: {
        type: String,
        default: null
    },

    providerHttpStatus: {
        type: Number,
        default: null
    },

    reviewReason: {
        type: String,
        default: null
    },

    acceptedAt: {
        type: Date,
        default: null
    }

}, {

    timestamps: true,

    strict: "throw",

    collection: "ifooddispatchattempts"
});

// Uma cotacao nao pode contratar dois pedidos.

schema.index(

    {
        merchantId: 1,
        quoteId: 1
    },

    {
        unique: true,
        name: "ifood_unique_merchant_quote"
    }
);

// Um pedido externo nao pode ser associado
// a dois pedidos locais.

schema.index(

    {
        merchantId: 1,
        providerOrderId: 1
    },

    {
        unique: true,

        partialFilterExpression: {

            providerOrderId: {
                $type: "string"
            }
        },

        name: "ifood_unique_provider_order"
    }
);

function getIfoodDispatchAttemptModel(connection) {

    return connection.models.IfoodDispatchAttempt ||

        connection.model(
            "IfoodDispatchAttempt",
            schema
        );
}

module.exports = {
    getIfoodDispatchAttemptModel
};

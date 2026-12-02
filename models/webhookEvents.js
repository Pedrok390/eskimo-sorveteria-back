
const mongoose = require("mongoose");

const webhookEventSchema = new mongoose.Schema(

    {
        provider: {
            type: String,
            required: true
        },

        merchantAccount: {
            type: String,
            required: true
        },

        environment: {
            type: String,
            enum: ["test", "production"],
            required: true
        },

        eventKey: {
            type: String,
            required: true
        },

        providerPaymentId: {
            type: String,
            required: true
        },

        status: {
            type: String,
            enum: [
                "pending",
                "processing",
                "processed"
            ],
            default: "pending"
        },

        attempts: {
            type: Number,
            default: 0,
            min: 0
        },

        nextAttemptAt: {
            type: Date,
            default: Date.now
        },

        leaseToken: {
            type: String,
            default: null
        },

        leaseUntil: {
            type: Date,
            default: null
        },

        processedAt: {
            type: Date,
            default: null
        },

        outcome: {
            type: String,
            default: null
        },

        lastError: {
            type: String,
            default: null
        }
    },

    {
        timestamps: true
    }
);

webhookEventSchema.index(

    {
        provider: 1,
        merchantAccount: 1,
        environment: 1,
        eventKey: 1
    },

    {
        unique: true
    }
);

webhookEventSchema.index({

    provider: 1,

    merchantAccount: 1,

    environment: 1,

    status: 1,

    nextAttemptAt: 1

});

module.exports = mongoose.model(

    "WebhookEvent",

    webhookEventSchema

);

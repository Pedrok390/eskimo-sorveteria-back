
const mongoose = require("mongoose");

// =====================================
// IDENTIFICAÇÃO DO ENTREGADOR
// =====================================

const courierSchema = new mongoose.Schema(
    {
        name: {
            type: String,
            default: null
        },

        photoUrl: {
            type: String,
            default: null,
            maxlength: 4096
        },

        vehicleLicensePlate: {
            type: String,
            default: null
        },

        vehicleType: {
            type: String,
            default: null
        },

        vehicleMake: {
            type: String,
            default: null
        },

        vehicleModel: {
            type: String,
            default: null
        },

        vehicleColor: {
            type: String,
            default: null
        },

        observedAt: {
            type: Date,
            default: null
        }
    },
    {
        _id: false
    }
);

// =====================================
// HISTÓRICO DA ENTREGA
// =====================================

const deliveryHistorySchema = new mongoose.Schema(
    {
        event: {
            type: String,
            enum: [
                "requested",
                "status_changed",
                "courier_near_pickup",
                "courier_near_dropoff"
            ],
            required: true
        },

        providerStatus: {
            type: String,
            default: null
        },

        observedAt: {
            type: Date,
            required: true
        },

        providerUpdatedAt: {
            type: Date,
            default: null
        }
    },
    {
        _id: false
    }
);

// =====================================
// ENTREGA
// =====================================

const deliverySchema = new mongoose.Schema(
    {
        order: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Order",
            required: true
        },

        store: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Store",
            required: true
        },

        provider: {
            type: String,
            required: true
        },

        environment: {
            type: String,
            enum: ["test", "production"],
            required: true
        },

        providerAccount: {
            type: String,
            required: true
        },

        providerDeliveryId: {
            type: String,
            default: null
        },

        externalReference: {
            type: String,
            required: true
        },

        idempotencyKey: {
            type: String,
            required: true
        },

        quoteId: {
            type: String,
            required: true
        },

        quoteExpiresAt: {
            type: Date,
            required: true
        },

        quotedFeeInCents: {
            type: Number,
            required: true,
            min: 0,
            validate: Number.isSafeInteger
        },

        providerFeeInCents: {
            type: Number,
            default: null,
            min: 0,
            validate: {
                validator: value =>
                    value === null ||
                    Number.isSafeInteger(value)
            }
        },

        currency: {
            type: String,
            default: "BRL",
            required: true
        },

        packageSize: {
            type: String,
            enum: [
                "small",
                "medium",
                "large",
                "xlarge"
            ],
            required: true
        },

        // SITUAÇÃO INTERNA DA INTEGRAÇÃO

        status: {
            type: String,
            enum: [
                "dispatching",
                "registered",
                "needs_review"
            ],
            default: "dispatching"
        },

        // SITUAÇÃO INFORMADA PELA UBER

        providerStatus: {
            type: String,
            default: null
        },

        trackingUrl: {
            type: String,
            default: null
        },

        courier: {
            type: courierSchema,
            default: null
        },

        lastCourier: {
            type: courierSchema,
            default: null
        },

        courierImminent: {
            type: Boolean,
            default: false
        },

        // PREVISÕES

        pickupEta: {
            type: Date,
            default: null
        },

        dropoffEta: {
            type: Date,
            default: null
        },

        // HISTÓRICO PERSISTENTE

        history: {
            type: [deliveryHistorySchema],
            default: []
        },

        // CONTROLE DA INTEGRAÇÃO

        // Intencao persistida antes do DELETE.
        // Nunca remover automaticamente.

        lalamoveCancellationRequestedAt: {

            type: Date,

            default: null
        },

        dispatchStartedAt: {
            type: Date,
            required: true
        },

        providerUpdatedAt: {
            type: Date,
            default: null
        },

        lastSyncedAt: {
            type: Date,
            default: null
        },

        reviewReason: {
            type: String,
            default: null
        },

        revision: {
            type: Number,
            default: 0,
            min: 0,
            validate: Number.isSafeInteger
        }
    },
    {
        timestamps: true
    }
);

// =====================================
// ÍNDICES
// =====================================

deliverySchema.index(
    { order: 1 },
    { unique: true }
);

deliverySchema.index(
    {
        provider: 1,
        providerAccount: 1,
        environment: 1,
        providerDeliveryId: 1
    },
    {
        unique: true,
        partialFilterExpression: {
            providerDeliveryId: {
                $type: "string"
            }
        }
    }
);

deliverySchema.index(
    {
        provider: 1,
        providerAccount: 1,
        environment: 1,
        externalReference: 1
    },
    {
        unique: true
    }
);

deliverySchema.index(
    {
        provider: 1,
        providerAccount: 1,
        environment: 1,
        idempotencyKey: 1
    },
    {
        unique: true
    }
);

deliverySchema.index({
    store: 1,
    status: 1,
    updatedAt: -1
});

module.exports = mongoose.model(
    "Delivery",
    deliverySchema
);

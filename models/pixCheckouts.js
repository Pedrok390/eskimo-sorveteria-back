
const mongoose = require("mongoose");

const pixCheckoutSchema = new mongoose.Schema({
    client: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Client",
        required: true
    },

    store: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Store",
        required: true
    },

    addressId: {
        type: mongoose.Schema.Types.ObjectId,
        required: true
    },

    // Identifica uma tentativa do checkout
    requestId: {
        type: String,
        required: true
    },

    // Impede reutilizar o mesmo requestId
    // para um carrinho ou endereço diferente
    requestHash: {
        type: String,
        required: true
    },

    // Dados calculados exclusivamente no servidor
    cartCalculation: {
        type: mongoose.Schema.Types.Mixed,
        required: true
    },

    deliveryAddress: {
        type: mongoose.Schema.Types.Mixed,
        required: true
    },

    delivery: {
        provider: {
            type: String,
            default: "uber_direct"
        },
        quoteId: {
            type: String,
            required: true
        },
        expiresAt: {
            type: Date,
            required: true
        },
        feeInCents: {
            type: Number,
            required: true
        }
    },

    amountInCents: {
        type: Number,
        required: true,
        min: 1
    },

    status: {
        type: String,
        enum: [
            "creating",
            "awaiting_payment",
            "payment_approved",
            "payment_rejected",
            "payment_cancelled",
            "needs_review"
        ],
        default: "creating"
    },

    payment: {
        provider: {
            type: String,
            default: "mercado_pago"
        },
        method: {
            type: String,
            default: "pix"
        },
        paymentId: {
            type: String,
            default: null
        },
        status: {
            type: String,
            default: "creating"
        },
        qrCode: {
            type: String,
            default: null
        },
        qrCodeBase64: {
            type: String,
            default: null
        },
        ticketUrl: {
            type: String,
            default: null
        },
        expiresAt: {
            type: Date,
            default: null
        },
        statusDetail: {
            type: String,
            default: null
        },

        approvedAt: {
            type: Date,
            default: null
        },

        providerUpdatedAt: {
            type: Date,
            default: null
        },

        lastSyncedAt: {
            type: Date,
            default: null
        },
    }
}, {
    timestamps: true
});

// A mesma tentativa não pode ser criada
// duas vezes para o mesmo cliente.
pixCheckoutSchema.index(
    { client: 1, requestId: 1 },
    { unique: true }
);

module.exports = mongoose.model(
    "PixCheckout",
    pixCheckoutSchema
);

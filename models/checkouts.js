
const mongoose = require("mongoose");

const checkoutSchema = new mongoose.Schema(
    {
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

        channel: {
            type: String,
            enum: ["online", "store"],
            default: "online"
        },

        requestId: {
            type: String,
            required: true
        },

        requestHash: {
            type: String,
            required: true
        },

        // DADOS DO CLIENTE

        // CPF informado para identificacao fiscal.
        // Nao integra o cadastro do cliente.

        fiscalRecipientConfirmed: {
            type: Boolean,
            default: false,
            select: false,
            immutable: true
        },

        fiscalRecipientCpf: {
            type: String,
            default: null,
            select: false,
            immutable: true,

            validate: {
                validator(value) {

                    if (value === null) return true;

                    const {
                        normalizeCpf,
                        isValidCpf
                    } = require("../utils/validateCpf");

                    return (
                        normalizeCpf(value) === value &&
                        isValidCpf(value)
                    );
                },

                message: "CPF fiscal invalido"
            }
        },

        customerSnapshot: {
            name: {
                type: String,
                default: ""
            },

            phone: {
                type: String,
                default: ""
            }
        },

        // CARRINHO E VALORES

        cartCalculation: {
            type: mongoose.Schema.Types.Mixed,
            required: true
        },

        amountInCents: {
            type: Number,
            required: true,
            min: 1,
            validate: Number.isSafeInteger
        },

        currency: {
            type: String,
            default: "BRL"
        },

        // ENTREGA

        fulfillmentMethod: {
            type: String,
            enum: ["delivery", "pickup"],
            default: "delivery"
        },

        addressId: {
            type: mongoose.Schema.Types.ObjectId,
            default: null
        },

        deliveryAddress: {
            type: mongoose.Schema.Types.Mixed,
            default: null
        },

        delivery: {
            provider: {
                type: String,
                default: null
            },

            quoteId: {
                type: String,
                default: null
            },

            expiresAt: {
                type: Date,
                default: null
            },

            feeInCents: {
                type: Number,
                default: 0,
                min: 0,
                validate: Number.isSafeInteger
            }
        },

        // STATUS DO CHECKOUT

        status: {
            type: String,
            enum: [
                "open",
                "submitted",
                "completed",
                "expired",
                "cancelled",
                "needs_review"
            ],
            default: "open"
        },

        expiresAt: {
            type: Date,
            default: null
        }
    },
    {
        timestamps: true
    }
);

// IMPEDIR CHECKOUTS DUPLICADOS

checkoutSchema.index(
    {
        client: 1,
        store: 1,
        requestId: 1
    },
    {
        unique: true
    }
);

checkoutSchema.index({
    client: 1,
    createdAt: -1
});

checkoutSchema.index({
    store: 1,
    status: 1,
    createdAt: -1
});

module.exports = mongoose.model(
    "Checkout",
    checkoutSchema
);

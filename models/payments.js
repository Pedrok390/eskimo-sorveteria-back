
const mongoose = require("mongoose");

const paymentSchema = new mongoose.Schema(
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

        // IDENTIFICADOR INTERNO DO PAGAMENTO

        requestId: {
            type: String,
            required: true
        },

        // FORMA DE PAGAMENTO

        method: {
            type: String,
            enum: [
                "pix",
                "credit",
                "debit",
                "cash",
                "voucher"
            ],
            required: true
        },

        // VALORES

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

        // DINHEIRO E TROCO

        receivedAmountInCents: {
            type: Number,
            default: null,
            min: 0,
            validate: {
                validator: (value) =>
                    value === null ||
                    Number.isSafeInteger(value)
            }
        },

        changeInCents: {
            type: Number,
            default: 0,
            min: 0,
            validate: Number.isSafeInteger
        },

        // ESTORNOS

        refundedAmountInCents: {
            type: Number,
            default: 0,
            min: 0,
            validate: Number.isSafeInteger
        },

        // STATUS FINANCEIRO

        status: {
            type: String,
            enum: [
                "pending",
                "processing",
                "approved",
                "rejected",
                "cancelled",
                "partially_refunded",
                "refunded",
                "needs_review"
            ],
            default: "pending"
        },

        // TENTATIVA QUE APROVOU O PAGAMENTO

        approvedAttempt: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "PaymentAttempt",
            default: null
        },

        // FUNCIONÁRIO RESPONSÁVEL

        employee: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null
        },

        approvedAt: {
            type: Date,
            default: null
        }
    },
    {
        timestamps: true
    }
);

paymentSchema.index(
    {
        order: 1,
        requestId: 1
    },
    {
        unique: true
    }
);

paymentSchema.index({
    order: 1,
    status: 1
});

paymentSchema.index({
    store: 1,
    createdAt: -1
});

paymentSchema.index({
    store: 1,
    method: 1,
    approvedAt: -1
});

module.exports = mongoose.model(
    "Payment",
    paymentSchema
);

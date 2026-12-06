const mongoose = require("mongoose");

const pdvSaleSchema = new mongoose.Schema(
    {
        store: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Store",
            required: true
        },

        cashRegister: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "CashRegister",
            required: true
        },

        cashSession: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "CashSession",
            required: true
        },

        employee: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true
        },

        order: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Order",
            required: true
        },

        // Identificador gerado antes de enviar a venda.

        requestId: {
            type: String,
            required: true,
            maxlength: 64
        },

        // Impede reutilizar o mesmo identificador
        // com uma composição de venda diferente.

        requestHash: {
            type: String,
            required: true,
            match: /^[a-f0-9]{64}$/
        },

        saleType: {
            type: String,
            enum: ["order", "fiscal"],
            required: true
        },

        environment: {
            type: String,
            enum: ["test", "production"],
            required: true
        },

        totalInCents: {
            type: Number,
            required: true,
            min: 1,
            validate: Number.isSafeInteger
        },

        cashReceivedInCents: {
            type: Number,
            default: 0,
            min: 0,
            validate: Number.isSafeInteger
        },

        cashChangeInCents: {
            type: Number,
            default: 0,
            min: 0,
            validate: Number.isSafeInteger
        },

        cashNetInCents: {
            type: Number,
            default: 0,
            min: 0,
            validate: Number.isSafeInteger
        },

        status: {
            type: String,
            enum: ["completed"],
            default: "completed"
        }
    },
    {
        timestamps: true
    }
);

// Impedir que uma mesma operação seja registrada duas vezes.

pdvSaleSchema.index(
    {
        store: 1,
        requestId: 1
    },
    {
        unique: true,
        name: "pdv_sale_request_unique"
    }
);

// Um pedido presencial possui somente um registro de venda.

pdvSaleSchema.index(
    { order: 1 },
    {
        unique: true,
        name: "pdv_sale_order_unique"
    }
);

// Consultas para fechamento de caixa.

pdvSaleSchema.index({
    store: 1,
    cashSession: 1,
    createdAt: -1
});

// Consultas para impressão da última compra.

pdvSaleSchema.index({
    store: 1,
    cashRegister: 1,
    createdAt: -1
});

module.exports = mongoose.model(
    "PdvSale",
    pdvSaleSchema
);
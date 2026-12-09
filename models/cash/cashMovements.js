const mongoose = require("mongoose");

const cashMovementSchema = new mongoose.Schema(
    {
        store: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Store",
            required: true,
            index: true
        },

        cashRegister: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "CashRegister",
            required: true
        },

        cashSession: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "CashSession",
            required: true,
            index: true
        },

        // Identificador único da movimentação.
        // Opcional no schema para preservar registros antigos.
        // Obrigatório nas novas requisições.

        requestId: {
            type: String,
            trim: true,
            maxlength: 64
        },

        environment: {
            type: String,
            enum: ["test", "production"]
        },

        type: {
            type: String,
            enum: ["withdrawal", "supply"],
            required: true
        },

        // Valor em centavos.

        amount: {
            type: Number,
            required: true,
            min: 1,
            validate: {
                validator: Number.isSafeInteger,
                message:
                    "O valor deve ser informado em centavos inteiros"
            }
        },

        reason: {
            type: String,
            required: true,
            trim: true,
            maxlength: 500
        },

        performedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true
        },

        operatorName: {
            type: String,
            trim: true,
            default: null
        },

        expectedCashBefore: {
            type: Number,
            validate: Number.isSafeInteger
        },

        expectedCashAfter: {
            type: Number,
            validate: Number.isSafeInteger
        }
    },
    {
        timestamps: true
    }
);

// =====================================
// HISTÓRICO DA SESSÃO
// =====================================

cashMovementSchema.index({
    cashSession: 1,
    createdAt: -1
});

// =====================================
// IMPEDIR MOVIMENTAÇÕES DUPLICADAS
// =====================================

cashMovementSchema.index(
    {
        store: 1,
        requestId: 1
    },
    {
        unique: true,

        name: "cash_movement_request_unique",

        partialFilterExpression: {
            requestId: {
                $type: "string"
            }
        }
    }
);

module.exports = mongoose.model(
    "CashMovement",
    cashMovementSchema
);
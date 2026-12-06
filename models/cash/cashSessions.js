
const mongoose = require("mongoose");

const {
    DENOMINATIONS
} = require("../../utils/cash/calculateCashCount");

// =====================================
// DENOMINAÇÕES
// =====================================

const denominationSchema = new mongoose.Schema(
    {
        value: {
            type: Number,
            required: true,
            enum: DENOMINATIONS
        },

        quantity: {
            type: Number,
            required: true,
            min: 0,
            max: 100000,
            validate: Number.isSafeInteger
        }
    },
    {
        _id: false
    }
);

// =====================================
// CONTAGEM DE DINHEIRO
// =====================================

const cashCountSchema = new mongoose.Schema(
    {
        denominations: {
            type: [denominationSchema],
            default: []
        },

        total: {
            type: Number,
            required: true,
            min: 0,
            validate: Number.isSafeInteger
        }
    },
    {
        _id: false
    }
);

// =====================================
// SESSÕES DE CAIXA
// =====================================

const cashSessionSchema = new mongoose.Schema(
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

        status: {
            type: String,
            enum: [
                "open",
                "closed"
            ],
            default: "open",
            required: true
        },

        // =====================================
        // ABERTURA
        // =====================================

        openedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true
        },

        openedAt: {
            type: Date,
            default: Date.now
        },

        openingCount: {
            type: cashCountSchema,
            required: true
        },

        // =====================================
        // FECHAMENTO
        // =====================================

        closedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null
        },

        closedAt: {
            type: Date,
            default: null
        },

        closingCount: {
            type: cashCountSchema,
            default: null
        },

        expectedCash: {
            type: Number,
            default: null
        },

        cashDifference: {
            type: Number,
            default: null
        },

        // Justificativa opcional.

        differenceReason: {
            type: String,
            trim: true,
            default: ""
        },

        closingNotes: {
            type: String,
            trim: true,
            default: ""
        }
    },

    {
        timestamps: true
    }
);

// =====================================
// IMPEDIR ABERTURAS DUPLICADAS
// =====================================

cashSessionSchema.index(
    {
        cashRegister: 1
    },
    {
        unique: true,

        partialFilterExpression: {
            status: "open"
        }
    }
);

// =====================================
// HISTÓRICO POR UNIDADE
// =====================================

cashSessionSchema.index({
    store: 1,
    openedAt: -1
});

module.exports = mongoose.model(
    "CashSession",
    cashSessionSchema
);

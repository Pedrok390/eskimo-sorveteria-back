const mongoose = require("mongoose");

const { Schema } = mongoose;

// =====================================
// CONTAGEM DE DINHEIRO
// =====================================

const denominationSchema = new Schema(
    {
        value: {
            type: Number,
            required: true,
            enum: [
                20000, 10000, 5000, 2000,
                1000, 500, 200, 100,
                50, 25, 10, 5, 1
            ]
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
// CONFERÊNCIA POR MAQUININHA
// =====================================

const terminalMethodSchema = new Schema(
    {
        method: {
            type: String,
            required: true,
            enum: [
                "pix",
                "credit",
                "debit",
                "voucher"
            ]
        },

        expectedInCents: {
            type: Number,
            required: true,
            min: 0,
            validate: Number.isSafeInteger
        },

        countedInCents: {
            type: Number,
            required: true,
            validate: Number.isSafeInteger
        },

        differenceInCents: {
            type: Number,
            required: true,
            validate: Number.isSafeInteger
        }
    },
    {
        _id: false
    }
);

const terminalClosingSchema = new Schema(
    {
        terminalId: {
            type: Schema.Types.ObjectId,
            default: null
        },

        terminalName: {
            type: String,
            required: true
        },

        methods: {
            type: [terminalMethodSchema],
            required: true
        },

        expectedInCents: {
            type: Number,
            required: true,
            min: 0,
            validate: Number.isSafeInteger
        },

        countedInCents: {
            type: Number,
            required: true,
            validate: Number.isSafeInteger
        },

        differenceInCents: {
            type: Number,
            required: true,
            validate: Number.isSafeInteger
        }
    },
    {
        _id: false
    }
);

// =====================================
// REGISTRO DEFINITIVO DO FECHAMENTO
// =====================================

const cashClosingSchema = new Schema(
    {
        schemaVersion: {
            type: Number,
            default: 1,
            enum: [1]
        },

        store: {
            type: Schema.Types.ObjectId,
            ref: "Store",
            required: true
        },

        cashRegister: {
            type: Schema.Types.ObjectId,
            ref: "CashRegister",
            required: true
        },

        cashSession: {
            type: Schema.Types.ObjectId,
            ref: "CashSession",
            required: true
        },

        requestId: {
            type: String,
            required: true,
            maxlength: 64
        },

        requestHash: {
            type: String,
            required: true
        },

        environment: {
            type: String,
            enum: ["test"],
            required: true
        },

        closingMode: {
            type: String,
            enum: ["individual"],
            default: "individual"
        },

        sessionRevision: {
            type: Number,
            required: true,
            min: 0,
            validate: Number.isSafeInteger
        },

        closedBy: {
            type: Schema.Types.ObjectId,
            ref: "User",
            required: true
        },

        operatorName: {
            type: String,
            required: true
        },

        closedAt: {
            type: Date,
            required: true
        },

        cash: {
            denominations: {
                type: [denominationSchema],
                required: true
            },

            expectedInCents: {
                type: Number,
                required: true,
                validate: Number.isSafeInteger
            },

            countedInCents: {
                type: Number,
                required: true,
                min: 0,
                validate: Number.isSafeInteger
            },

            differenceInCents: {
                type: Number,
                required: true,
                validate: Number.isSafeInteger
            }
        },

        electronic: {
            terminals: {
                type: [terminalClosingSchema],
                default: []
            },

            expectedInCents: {
                type: Number,
                required: true,
                min: 0,
                validate: Number.isSafeInteger
            },

            countedInCents: {
                type: Number,
                required: true,
                validate: Number.isSafeInteger
            },

            differenceInCents: {
                type: Number,
                required: true,
                validate: Number.isSafeInteger
            }
        },

        differenceReason: {
            type: String,
            trim: true,
            maxlength: 500,
            default: ""
        },

        closingNotes: {
            type: String,
            trim: true,
            maxlength: 1000,
            default: ""
        },

        // Cópia da conferência calculada
        // pelo servidor no momento do fechamento.

        financialSnapshot: {
            type: Schema.Types.Mixed,
            required: true
        }
    },
    {
        timestamps: true
    }
);

// =====================================
// IMPEDIR DOIS FECHAMENTOS DA MESMA SESSÃO
// =====================================

cashClosingSchema.index(
    {
        cashSession: 1
    },
    {
        unique: true,
        name: "cash_closing_session_unique"
    }
);

// =====================================
// IDEMPOTÊNCIA
// =====================================

cashClosingSchema.index(
    {
        store: 1,
        requestId: 1
    },
    {
        unique: true,
        name: "cash_closing_request_unique"
    }
);

cashClosingSchema.index({
    store: 1,
    closedAt: -1
});

module.exports = mongoose.model(
    "CashClosing",
    cashClosingSchema
);
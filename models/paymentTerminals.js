
const mongoose = require("mongoose");

const TERMINAL_METHODS = [
    "pix",
    "credit",
    "debit",
    "voucher"
];

// =====================================
// REGRAS DE TAXAS
// =====================================

const feeRuleSchema = new mongoose.Schema(
    {
        method: {
            type: String,
            enum: TERMINAL_METHODS,
            required: true
        },

        installments: {
            type: Number,
            default: null,
            min: 1,
            max: 24,
            validate: {
                validator: (value) =>
                    value === null ||
                    Number.isSafeInteger(value)
            }
        },

        percentage: {
            type: Number,
            required: true,
            min: 0,
            max: 100,
            validate: {
                validator: (value) =>
                    Math.abs(
                        value * 100 -
                        Math.round(value * 100)
                    ) < 0.000001,

                message: "Informe até duas casas decimais"
            }
        }
    },
    {
        _id: false
    }
);

// =====================================
// MAQUININHAS
// =====================================

const paymentTerminalSchema = new mongoose.Schema(
    {
        store: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Store",
            required: true
        },

        name: {
            type: String,
            required: true,
            trim: true,
            maxlength: 80
        },

        operator: {
            type: String,
            required: true,
            trim: true,
            maxlength: 80
        },

        serialNumber: {
            type: String,
            trim: true,
            maxlength: 100,
            default: null
        },

        processingMode: {
            type: String,
            enum: ["manual", "integrated"],
            default: "manual"
        },

        supportedMethods: {
            type: [
                {
                    type: String,
                    enum: TERMINAL_METHODS
                }
            ],

            required: true,

            validate: {
                validator: (methods) =>
                    methods.length > 0 &&
                    new Set(methods).size === methods.length,

                message: "Formas de pagamento inválidas"
            }
        },

        // CONFIGURAÇÃO OPCIONAL DE TAXAS

        feeSettings: {

            enabled: {
                type: Boolean,
                default: false
            },

            rules: {
                type: [feeRuleSchema],
                default: []
            }
        },

        active: {
            type: Boolean,
            default: true
        }
    },
    {
        timestamps: true,
        optimisticConcurrency: true
    }
);

// =====================================
// ÍNDICES
// =====================================

// Impedir nomes duplicados na mesma loja.

paymentTerminalSchema.index(
    {
        store: 1,
        name: 1
    },
    {
        unique: true,
        collation: {
            locale: "pt",
            strength: 2
        }
    }
);

paymentTerminalSchema.index({
    store: 1,
    active: 1
});

module.exports = mongoose.model(
    "PaymentTerminal",
    paymentTerminalSchema
);

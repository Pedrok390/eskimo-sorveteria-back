
const mongoose = require("mongoose");

// =====================================
// FORMAS DE PAGAMENTO
// =====================================

const METHODS = [
    "cash",
    "pix",
    "credit",
    "debit",
    "voucher"
];

// =====================================
// PRODUTOS DEVOLVIDOS
// =====================================

const returnedItemSchema = new mongoose.Schema(
    {
        product: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Product",
            required: true
        },

        storeProduct: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "StoreProduct",
            required: true
        },

        quantity: {
            type: Number,
            required: true,
            min: 1,
            validate: Number.isSafeInteger
        }
    },
    {
        _id: false
    }
);

// =====================================
// ESTORNOS INDIVIDUAIS
// =====================================

const refundSchema = new mongoose.Schema(
    {
        payment: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Payment",
            required: true
        },

        paymentAttempt: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "PaymentAttempt",
            required: true
        },

        method: {
            type: String,
            enum: METHODS,
            required: true
        },

        amountInCents: {
            type: Number,
            required: true,
            min: 1,
            validate: Number.isSafeInteger
        },

        processingMode: {
            type: String,
            enum: ["manual"],
            required: true
        },

        terminal: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "PaymentTerminal",
            default: null
        },

        terminalSnapshot: {
            name: {
                type: String,
                default: null
            },

            operator: {
                type: String,
                default: null
            }
        },

        installments: {
            type: Number,
            default: null,
            min: 1,

            validate: value =>
                value === null ||
                Number.isSafeInteger(value)
        },

        confirmed: {
            type: Boolean,
            required: true
        },

        confirmedAt: {
            type: Date,
            required: true
        }
    },
    {
        _id: false
    }
);

// =====================================
// CANCELAMENTO DA VENDA
// =====================================

const pdvSaleCancellationSchema =
    new mongoose.Schema(
        {
            schemaVersion: {
                type: Number,
                enum: [1, 2],
                default: 1
            },

            store: {
                type: mongoose.Schema.Types.ObjectId,
                ref: "Store",
                required: true
            },

            pdvSale: {
                type: mongoose.Schema.Types.ObjectId,
                ref: "PdvSale",
                required: true
            },

            order: {
                type: mongoose.Schema.Types.ObjectId,
                ref: "Order",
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

            cancelledBy: {
                type: mongoose.Schema.Types.ObjectId,
                ref: "User",
                required: true
            },

            reason: {
                type: String,
                required: true,
                trim: true,
                minlength: 3,
                maxlength: 500
            },

            environment: {
                type: String,
                enum: ["test"],
                required: true
            },

            refundMethod: {
                type: String,
                enum: [...METHODS, "mixed"],
                required: true
            },

            refundInCents: {
                type: Number,
                required: true,
                min: 1,
                validate: Number.isSafeInteger
            },

            // Somente a devolução em dinheiro
            // afeta o saldo físico do caixa.

            cashRefundInCents: {
                type: Number,
                min: 0,
                validate: Number.isSafeInteger,

                required: function () {
                    return this.schemaVersion === 2;
                }
            },

            electronicRefundInCents: {
                type: Number,
                min: 0,
                validate: Number.isSafeInteger,

                required: function () {
                    return this.schemaVersion === 2;
                }
            },

            // Preservar registros antigos
            // que ainda não possuem este campo.

            refunds: {
                type: [refundSchema],
                default: undefined,

                required: function () {
                    return this.schemaVersion === 2;
                }
            },

            returnedItems: {
                type: [returnedItemSchema],
                required: true
            },

            payments: [
                {
                    type: mongoose.Schema.Types.ObjectId,
                    ref: "Payment"
                }
            ],

            refundConfirmed: {
                type: Boolean,
                required: true
            },

            stockReturnConfirmed: {
                type: Boolean,
                required: true
            }
        },
        {
            timestamps: true,
            strict: "throw"
        }
    );

// =====================================
// VALIDAR TOTAL DOS ESTORNOS
// =====================================

pdvSaleCancellationSchema.pre(
    "validate",
    function () {
        if (this.schemaVersion !== 2) {
            return;
        }

        const refunds = this.refunds || [];

        if (!refunds.length) {
            this.invalidate(
                "refunds",
                "Informe os pagamentos estornados."
            );

            return;
        }

        const paymentIds = refunds.map(
            refund => String(refund.payment)
        );

        if (
            new Set(paymentIds).size !==
            paymentIds.length
        ) {
            this.invalidate(
                "refunds",
                "Pagamentos estornados duplicados."
            );
        }

        const total = refunds.reduce(
            (sum, refund) =>
                sum + refund.amountInCents,
            0
        );

        const cash = refunds
            .filter(refund => refund.method === "cash")
            .reduce(
                (sum, refund) =>
                    sum + refund.amountInCents,
                0
            );

        if (
            !Number.isSafeInteger(total) ||
            total !== this.refundInCents ||
            cash !== this.cashRefundInCents ||
            total - cash !==
                this.electronicRefundInCents
        ) {
            this.invalidate(
                "refunds",
                "Os valores dos estornos estão inconsistentes."
            );
        }

        if (
            refunds.some(
                refund => refund.confirmed !== true
            ) ||
            this.refundConfirmed !== true ||
            this.stockReturnConfirmed !== true
        ) {
            this.invalidate(
                "refunds",
                "Estornos e devolução de estoque devem ser confirmados."
            );
        }
    }
);

// =====================================
// IMPEDIR CANCELAMENTOS DUPLICADOS
// =====================================

pdvSaleCancellationSchema.index(
    { order: 1 },
    {
        unique: true,
        name: "pdv_cancellation_order_unique"
    }
);

pdvSaleCancellationSchema.index(
    { pdvSale: 1 },
    {
        unique: true,
        name: "pdv_cancellation_sale_unique"
    }
);

// =====================================
// RELATÓRIOS E FECHAMENTO DE CAIXA
// =====================================

pdvSaleCancellationSchema.index({
    store: 1,
    createdAt: -1
});

pdvSaleCancellationSchema.index({
    store: 1,
    cashSession: 1,
    createdAt: -1
});

module.exports = mongoose.model(
    "PdvSaleCancellation",
    pdvSaleCancellationSchema
);

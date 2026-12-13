
const mongoose = require("mongoose");

const paymentAttemptSchema = new mongoose.Schema(
    {
        payment: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Payment",
            required: true
        },
        requestId: {
            type: String,
            required: true,
            trim: true,
            maxlength: 128
        },

        // PROVEDOR DE PAGAMENTO

        provider: {
            type: String,
            required: true,
            trim: true
        },

        // Identificador interno da conta recebedora.
        // Não deve conter credenciais ou Access Tokens.

        merchantAccount: {
            type: String,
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

        processingMode: {
            type: String,
            enum: ["manual", "integrated"],
            required: true
        },

        environment: {
            type: String,
            enum: ["test", "production"],
            required: true
        },

        // IDENTIFICADORES

        providerPaymentId: {
            type: String,
            default: null
        },

        externalReference: {
            type: String,
            default: null
        },

        idempotencyKey: {
            type: String,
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

        // STATUS NORMALIZADO

        status: {
            type: String,
            enum: [
                "creating",
                "pending",
                "processing",
                "approved",
                "rejected",
                "cancelled",
                "expired",
                "partially_refunded",
                "refunded",
                "needs_review"
            ],
            default: "creating"
        },

        // Impede duas tentativas ativas
        // para o mesmo pagamento.

        active: {
            type: Boolean,
            default: true
        },

        // STATUS ORIGINAL DO PROVEDOR

        providerStatus: {
            type: String,
            default: null
        },

        statusDetail: {
            type: String,
            default: null
        },

        // CLASSIFICACAO FISCAL DO PAGAMENTO

        fiscalPaymentType: {
            type: String,

            enum: [
                ...require("../utils/fiscalPaymentType")
                    .ALL_TYPES,
                null
            ],

            default: null,

            immutable: true
        },

        // INFORMAÇÕES ESPECÍFICAS DO PIX

        pix: {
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
            }
        },

        // INFORMAÇÕES NÃO SENSÍVEIS DO CARTÃO

        card: {
            brand: {
                type: String,
                default: null
            },

            lastFourDigits: {
                type: String,
                default: null,
                match: /^\d{4}$/
            },

            installments: {
                type: Number,
                default: null,
                min: 1,
                validate: {
                    validator: (value) =>
                        value === null ||
                        Number.isSafeInteger(value)
                }
            }
        },

        // INFORMAÇÕES FINANCEIRAS

        providerFeeInCents: {
            type: Number,
            default: null,
            min: 0,
            validate: {
                validator: (value) =>
                    value === null ||
                    Number.isSafeInteger(value)
            }
        },
        feeSnapshot: {
            percentage: {
                type: Number,
                default: null,
                min: 0,
                max: 100
            },

            estimatedFeeInCents: {
                type: Number,
                default: null,
                min: 0,
                validate: {
                    validator: (value) =>
                        value === null ||
                        Number.isSafeInteger(value)
                }
            },

            estimatedNetAmountInCents: {
                type: Number,
                default: null,
                min: 0,
                validate: {
                    validator: (value) =>
                        value === null ||
                        Number.isSafeInteger(value)
                }
            }
        },

        refundedAmountInCents: {
            type: Number,
            default: 0,
            min: 0,
            validate: Number.isSafeInteger
        },

        // DATAS

        expiresAt: {
            type: Date,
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
        dispatchStartedAt: {
            type: Date,
            default: null
        },
    },
    {
        timestamps: true
    }
);

// PROTEGER A IDEMPOTÊNCIA

paymentAttemptSchema.index(
    {
        provider: 1,
        merchantAccount: 1,
        environment: 1,
        idempotencyKey: 1
    },
    {
        unique: true
    }
);
paymentAttemptSchema.index(
    {
        payment: 1,
        requestId: 1
    },
    {
        unique: true
    }
);

// IMPEDIR REGISTROS DUPLICADOS
// DA MESMA TRANSAÇÃO EXTERNA

paymentAttemptSchema.index(
    {
        provider: 1,
        merchantAccount: 1,
        environment: 1,
        providerPaymentId: 1
    },
    {
        unique: true,

        partialFilterExpression: {
            providerPaymentId: {
                $type: "string"
            }
        }
    }
);

paymentAttemptSchema.index({
    terminal: 1,
    approvedAt: -1
});

// PERMITIR SOMENTE UMA TENTATIVA ATIVA
// POR PAGAMENTO

paymentAttemptSchema.index(
    {
        payment: 1
    },
    {
        unique: true,

        partialFilterExpression: {
            active: true
        }
    }
);

paymentAttemptSchema.index({
    payment: 1,
    createdAt: -1
});

module.exports = mongoose.model(
    "PaymentAttempt",
    paymentAttemptSchema
);

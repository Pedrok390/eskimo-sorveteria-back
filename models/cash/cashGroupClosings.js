
const mongoose = require("mongoose");

const { Schema } = mongoose;

const DENOMINATIONS = [
    20000, 10000, 5000, 2000,
    1000, 500, 200,
    100, 50, 25, 10, 5, 1
];

const METHODS = [
    "pix",
    "credit",
    "debit",
    "voucher"
];

// =====================================
// CAMPOS AUXILIARES
// =====================================

function integerField({
    nonnegative = false
} = {}) {
    return {
        type: Number,

        required: true,

        validate: {
            validator: value =>
                Number.isSafeInteger(value) &&
                (!nonnegative || value >= 0),

            message: "Valor inteiro inválido."
        }
    };
}

function objectIdField() {
    return {
        type: Schema.Types.ObjectId,
        required: true
    };
}

// =====================================
// DENOMINAÇÕES
// =====================================

const denominationSchema = new Schema(
    {
        value: {
            type: Number,
            enum: DENOMINATIONS,
            required: true
        },

        quantity: {
            ...integerField({
                nonnegative: true
            }),

            max: 100000
        }
    },
    {
        _id: false
    }
);

// =====================================
// CONFERÊNCIA DE DINHEIRO
// =====================================

const cashCountSchema = new Schema(
    {
        denominations: {
            type: [denominationSchema],

            required: true,

            validate: {
                validator: items =>
                    items.length ===
                        DENOMINATIONS.length &&

                    new Set(
                        items.map(item => item.value)
                    ).size === DENOMINATIONS.length,

                message:
                    "Contagem de denominações inválida."
            }
        },

        expectedInCents:
            integerField(),

        countedInCents:
            integerField({
                nonnegative: true
            }),

        differenceInCents:
            integerField()
    },
    {
        _id: false
    }
);

// =====================================
// SESSÃO INTEGRANTE DO GRUPO
// =====================================

const groupSessionSchema = new Schema(
    {
        cashSessionId:
            objectIdField(),

        cashRegisterId:
            objectIdField(),

        cashRegisterName: {
            type: String,
            required: true
        },

        cashRegisterCode: {
            type: String,
            default: null
        },

        openedAt: {
            type: Date,
            required: true
        },

        openedBy: {
            type: Schema.Types.ObjectId,
            default: null
        },

        sessionRevision:
            integerField({
                nonnegative: true
            }),

        cash: {
            type: cashCountSchema,
            required: true
        },

        // Prévia financeira individual.
        // Não contém atribuição de valores
        // eletrônicos efetivamente conferidos.

        financialSnapshot: {
            type: Schema.Types.Mixed,
            required: true
        }
    },
    {
        _id: false
    }
);

// =====================================
// FORMAS DE PAGAMENTO
// =====================================

const electronicMethodSchema = new Schema(
    {
        method: {
            type: String,
            enum: METHODS,
            required: true
        },

        expectedInCents:
            integerField({
                nonnegative: true
            }),

        countedInCents:
            integerField(),

        differenceInCents:
            integerField()
    },
    {
        _id: false
    }
);

// =====================================
// MAQUININHA CONSOLIDADA
// =====================================

const terminalSchema = new Schema(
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
            type: [electronicMethodSchema],
            required: true,

            validate: {
                validator: items =>
                    items.length === METHODS.length &&

                    new Set(
                        items.map(item => item.method)
                    ).size === METHODS.length,

                message:
                    "Formas de pagamento inválidas."
            }
        },

        expectedInCents:
            integerField({
                nonnegative: true
            }),

        countedInCents:
            integerField(),

        differenceInCents:
            integerField()
    },
    {
        _id: false
    }
);

// =====================================
// TOTAIS DO GRUPO
// =====================================

const totalsSchema = new Schema(
    {
        expectedInCents:
            integerField(),

        countedInCents:
            integerField(),

        differenceInCents:
            integerField()
    },
    {
        _id: false
    }
);

const electronicSchema = new Schema(
    {
        terminals: {
            type: [terminalSchema],
            required: true
        },

        expectedInCents:
            integerField({
                nonnegative: true
            }),

        countedInCents:
            integerField(),

        differenceInCents:
            integerField()
    },
    {
        _id: false
    }
);

// =====================================
// FECHAMENTO EM GRUPO
// =====================================

const cashGroupClosingSchema = new Schema(
    {
        schemaVersion: {
            type: Number,
            enum: [1],
            default: 1,
            required: true
        },

        store:
            objectIdField(),

        storeName: {
            type: String,
            required: true
        },

        requestId: {
            type: String,
            required: true,

            match:
                /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
        },

        requestHash: {
            type: String,
            required: true,

            match:
                /^[a-f0-9]{64}$/
        },

        environment: {
            type: String,
            enum: ["test"],
            required: true
        },

        closingMode: {
            type: String,
            enum: ["group"],
            default: "group",
            required: true
        },

        closedBy:
            objectIdField(),

        operatorName: {
            type: String,
            required: true
        },

        closedAt: {
            type: Date,
            required: true
        },

        sessions: {
            type: [groupSessionSchema],
            required: true,

            validate: {
                validator: items =>

                    items.length > 0 &&
                    items.length <= 100 &&

                    new Set(
                        items.map(item =>
                            String(item.cashSessionId)
                        )
                    ).size === items.length &&

                    new Set(
                        items.map(item =>
                            String(item.cashRegisterId)
                        )
                    ).size === items.length,

                message:
                    "Sessões do fechamento em grupo inválidas."
            }
        },

        cash: {
            type: totalsSchema,
            required: true
        },

        electronic: {
            type: electronicSchema,
            required: true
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

        hasDifferences: {
            type: Boolean,
            required: true
        },

        // Totais consolidados e origem
        // dos pagamentos por sessão.

        financialSnapshot: {
            type: Schema.Types.Mixed,
            required: true
        }
    },
    {
        timestamps: true,
        strict: "throw"
    }
);

// =====================================
// PROTEGER CONTRA DUPLICIDADE
// =====================================

cashGroupClosingSchema.index(
    {
        store: 1,
        requestId: 1
    },
    {
        unique: true
    }
);

// Uma sessão não pode integrar
// dois fechamentos em grupo diferentes.

cashGroupClosingSchema.index(
    {
        "sessions.cashSessionId": 1
    },
    {
        unique: true
    }
);

cashGroupClosingSchema.index({
    store: 1,
    closedAt: -1
});

module.exports = mongoose.model(
    "CashGroupClosing",
    cashGroupClosingSchema
);

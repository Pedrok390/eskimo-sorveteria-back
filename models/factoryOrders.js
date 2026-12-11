const mongoose = require("mongoose");

const {
    MAX_ITEMS,
    MAX_CRATES
} = require("../utils/factoryOrderCalculator");

const ObjectId =
    mongoose.Schema.Types.ObjectId;

function integer(min = 0, max = Number.MAX_SAFE_INTEGER) {
    return {
        type: Number,
        required: true,
        min,
        max,
        validate: Number.isSafeInteger
    };
}

function reference(ref, immutable = false) {
    return {
        type: ObjectId,
        ref,
        required: true,
        immutable
    };
}

// =====================================
// SNAPSHOT DA VINCULACAO
// =====================================

const mappingSnapshotSchema =
    new mongoose.Schema(
        {
            mapping:
                reference("FactoryProductMapping"),

            revision:
                integer(1),

            product:
                reference("Product"),

            storeProduct:
                reference("StoreProduct"),

            stockUnitsPerCrate:
                integer(1, 100000)
        },
        { _id: false }
    );

// =====================================
// ITENS DO PEDIDO
// =====================================

const itemSchema = new mongoose.Schema(
    {
        factoryCode: {
            type: String,
            required: true,
            match: /^\d{1,20}$/
        },

        description: {
            type: String,
            required: true,
            maxlength: 2000
        },

        crates:
            integer(1, MAX_CRATES),

        unitsPerCrate:
            integer(1),

        factoryUnits:
            integer(1),

        grossCratePriceInCents:
            integer(),

        discountRate: {
            type: Number,
            required: true,
            min: 0,
            max: 1
        },

        quantityCell: {
            type: String,
            required: true
        },

        discountGroupCell: {
            type: String,
            required: true
        },

        grossInCents:
            integer(),

        discountInCents:
            integer(),

        netInCents:
            integer(),

        mappingStatus: {
            type: String,

            enum: [
                "linked",
                "unlinked",
                "review"
            ],

            default: "unlinked"
        },

        mappingSnapshot: {
            type: mappingSnapshotSchema,
            default: null
        }
    },
    { _id: false }
);

// =====================================
// GRUPOS DE DESCONTO
// =====================================

const discountGroupSchema =
    new mongoose.Schema(
        {
            totalCell: {
                type: String,
                required: true
            },

            discountRate: {
                type: Number,
                required: true,
                min: 0,
                max: 1
            },

            grossInCents:
                integer(),

            discountInCents:
                integer(),

            netInCents:
                integer()
        },
        { _id: false }
    );

// =====================================
// TOTAIS
// =====================================

const totalsSchema = new mongoose.Schema(
    {
        distinctProducts:
            integer(1, MAX_ITEMS),

        totalCrates:
            integer(1),

        totalFactoryUnits:
            integer(1),

        grossInCents:
            integer(),

        discountInCents:
            integer(),

        netInCents:
            integer()
    },
    { _id: false }
);

// =====================================
// PEDIDO PRINCIPAL
// =====================================

const factoryOrderSchema =
    new mongoose.Schema(
        {
            store:
                reference("Store", true),

            supplier:
                reference("Supplier", true),

            template:
                reference("FactoryTemplate", true),

            templateVersion: {
                ...integer(1),
                immutable: true
            },

            templateSha256: {
                type: String,
                required: true,
                match: /^[a-f0-9]{64}$/,
                immutable: true
            },

            // Identificador para proteger
            // futuras tentativas repetidas de criação.

            clientRequestId: {
                type: String,
                required: true,
                match: /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i,
                immutable: true
            },

            creationHash: {
                type: String,
                required: true,
                match: /^[a-f0-9]{64}$/,
                immutable: true
            },

            status: {
                type: String,

                enum: [
                    "draft",
                    "cancelled"
                ],

                default: "draft"
            },

            revision: {
                ...integer(1),
                default: 1
            },

            items: {
                type: [itemSchema],
                required: true,

                validate: {
                    validator: items =>
                        items.length >= 1 &&
                        items.length <= MAX_ITEMS &&

                        new Set(
                            items.map(item =>
                                item.factoryCode
                            )
                        ).size === items.length,

                    message:
                        "Lista de produtos inválida."
                }
            },

            discountGroups: {
                type: [discountGroupSchema],
                required: true
            },

            totals: {
                type: totalsSchema,
                required: true
            },

            notes: {
                type: String,
                trim: true,
                maxlength: 2000,
                default: ""
            },

            createdBy:
                reference("User", true),

            updatedBy:
                reference("User"),

            cancelledAt: {
                type: Date,
                default: null
            },

            cancelledBy: {
                type: ObjectId,
                ref: "User",
                default: null
            }
        },

        {
            timestamps: true
        }
    );

// =====================================
// VALIDAR CONSISTENCIA DOS VALORES
// =====================================

factoryOrderSchema.pre("validate", function () {

    if (!this.totals || !this.items?.length) {
        return;
    }

    const sum = (list, field) =>
        list.reduce(
            (total, item) =>
                total + item[field],
            0
        );

    const totals = this.totals;

    if (
        totals.distinctProducts !==
            this.items.length ||

        totals.totalCrates !==
            sum(this.items, "crates") ||

        totals.totalFactoryUnits !==
            sum(this.items, "factoryUnits")
    ) {
        this.invalidate(
            "totals",
            "Quantidades inconsistentes."
        );
    }

    for (const field of [
        "grossInCents",
        "discountInCents",
        "netInCents"
    ]) {

        if (
            totals[field] !==
                sum(this.items, field) ||

            totals[field] !==
                sum(this.discountGroups, field)
        ) {
            this.invalidate(
                "totals",
                "Valores monetários inconsistentes."
            );
        }
    }

    for (const item of this.items) {

        if (
            item.grossInCents -
                item.discountInCents !==
                item.netInCents ||

            item.factoryUnits !==
                item.crates * item.unitsPerCrate ||

            item.grossInCents !==
                item.crates *
                item.grossCratePriceInCents ||

            (
                item.mappingStatus === "linked" &&
                !item.mappingSnapshot
            )
        ) {
            this.invalidate(
                "items",
                "Dados do produto inconsistentes."
            );
        }
    }
});

// =====================================
// INDICES
// =====================================

factoryOrderSchema.index({
    store: 1,
    supplier: 1,
    createdAt: -1
});

factoryOrderSchema.index({
    store: 1,
    status: 1,
    createdAt: -1
});

factoryOrderSchema.index(
    {
        store: 1,
        supplier: 1,
        clientRequestId: 1
    },

    {
        unique: true,
        name: "factory_order_request_unique"
    }
);

factoryOrderSchema.index({
    template: 1
});



// =====================================
// CONTROLE DE ENVIO DO PEDIDO
// =====================================

factoryOrderSchema.add({

    emailDispatch: {

        type: new mongoose.Schema({

            status: {

                type: String,

                enum: [
                    "reserved",
                    "sending",
                    "accepted",
                    "uncertain",
                    "rejected"
                ],

                required: true
            },

            claimId: {

                type: String,

                required: true,

                maxlength: 36
            },

            idempotencyKey: {

                type: String,

                required: true,

                maxlength: 200
            },

            previewToken: {

                type: String,

                required: true,

                match: /^[a-f0-9]{64}$/
            },

            orderRevision: {

                type: Number,

                required: true,

                min: 1,

                validate: Number.isSafeInteger
            },

            settingsRevision: {

                type: Number,

                required: true,

                min: 1,

                validate: Number.isSafeInteger
            },

            snapshot: {

                type: mongoose.Schema.Types.Mixed,

                required: true
            },

            reservedBy: {

                type: mongoose.Schema.Types.ObjectId,

                ref: "User",

                required: true
            },

            reservedAt: {

                type: Date,

                required: true
            },

            updatedAt: {

                type: Date,

                required: true
            },

            acceptedAt: {

                type: Date,

                default: null
            },

            providerId: {

                type: String,

                default: "",

                maxlength: 200
            },

            errorCode: {

                type: String,

                default: "",

                maxlength: 100
            }

        }, {

            _id: false
        }),

        default: undefined
    }
});




// =====================================
// ACOMPANHAMENTO DA ENTREGA DO EMAIL
// =====================================

factoryOrderSchema.path("emailDispatch").schema.add({

    delivery: {

        type: new mongoose.Schema({

            lastDeliveryEvent: {

                type: String,

                default: "",

                maxlength: 80
            },

            checkedAt: {

                type: Date,

                default: null
            },

            lastAttemptAt: {

                type: Date,

                default: null
            },

            errorCode: {

                type: String,

                default: "",

                maxlength: 100
            }

        }, {
            _id: false
        }),

        default: undefined
    }
});




// =====================================
// RECUPERACAO DE ENVIOS INTERROMPIDOS
// =====================================

factoryOrderSchema.path("emailDispatch").schema.add({

    safeToRelease: {

        type: Boolean,

        default: false
    }
});

factoryOrderSchema.add({

    emailDispatchHistory: {

        type: [

            new mongoose.Schema({

                dispatch: {

                    type: mongoose.Schema.Types.Mixed,

                    required: true
                },

                reason: {

                    type: String,

                    required: true,

                    minlength: 10,

                    maxlength: 500
                },

                releasedBy: {

                    type: mongoose.Schema.Types.ObjectId,

                    ref: "User",

                    required: true
                },

                releasedAt: {

                    type: Date,

                    required: true
                },

                previousRevision: {

                    type: Number,

                    required: true,

                    min: 1
                },

                nextRevision: {

                    type: Number,

                    required: true,

                    min: 2
                }

            }, {
                _id: false
            })
        ],

        default: undefined,

        select: false
    }
});




// =====================================
// REGISTRO DAS ENTREGAS FISICAS
// =====================================

factoryOrderSchema.add({

    factoryReceiving: {

        type: new mongoose.Schema({

            revision: {

                type: Number,

                default: 0,

                min: 0,

                validate: Number.isSafeInteger
            },

            records: {

                type: [

                    new mongoose.Schema({

                        clientRequestId: {

                            type: String,

                            required: true,

                            maxlength: 36
                        },

                        requestHash: {

                            type: String,

                            required: true,

                            match: /^[a-f0-9]{64}$/
                        },

                        orderRevision: {

                            type: Number,

                            required: true,

                            min: 1
                        },

                        receivingRevision: {

                            type: Number,

                            required: true,

                            min: 1
                        },

                        status: {

                            type: String,

                            enum: [
                                "pending_review",
                                "approved",
                                "rejected",
                                "posted"
                            ],

                            default: "pending_review"
                        },

                        items: {

                            type: [

                                new mongoose.Schema({

                                    factoryCode: {

                                        type: String,

                                        required: true,

                                        match: /^\d{1,20}$/
                                    },

                                    goodUnits: {

                                        type: Number,

                                        required: true,

                                        min: 0,

                                        max: 1000000000,

                                        validate:
                                            Number.isSafeInteger
                                    },

                                    damagedUnits: {

                                        type: Number,

                                        required: true,

                                        min: 0,

                                        max: 1000000000,

                                        validate:
                                            Number.isSafeInteger
                                    }

                                }, {
                                    _id: false
                                })
                            ],

                            required: true
                        },

                        notes: {

                            type: String,

                            default: "",

                            maxlength: 1000
                        },

                        countedBy: {

                            type: mongoose.Schema.Types.ObjectId,

                            ref: "User",

                            required: true
                        },

                        

                        reviewedBy: {

                            type: mongoose.Schema.Types.ObjectId,

                            ref: "User",

                            default: null
                        },

                        reviewedAt: {

                            type: Date,

                            default: null
                        },

                        reviewNotes: {

                            type: String,

                            default: "",

                            maxlength: 500
                        },

                        

                        postedBy: {
                            type: mongoose.Schema.Types.ObjectId,
                            ref: "User",
                            default: null
                        },

                        postedAt: {
                            type: Date,
                            default: null
                        },

                        excessAcknowledged: {

                            type: Boolean,

                            default: false
                        },

                        countedAt: {

                            type: Date,

                            required: true
                        }

                    })
                ],

                default: []
            }

        }, {
            _id: false
        }),

        default: undefined,

        select: false
    }
});


module.exports = mongoose.model(
    "FactoryOrder",
    factoryOrderSchema
);

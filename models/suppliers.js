const mongoose = require("mongoose");

const supplierSchema = new mongoose.Schema(
    {
        store: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Store",
            required: true,
            immutable: true
        },

        name: {
            type: String,
            required: true,
            trim: true,
            maxlength: 150
        },

        nameKey: {
            type: String,
            required: true,
            maxlength: 150
        },

        type: {
            type: String,
            enum: ["factory", "other"],
            default: "other",
            required: true
        },

        legalName: {
            type: String,
            trim: true,
            maxlength: 200,
            default: ""
        },

        document: {
            type: String,
            trim: true,
            maxlength: 40,
            default: ""
        },

        contactName: {
            type: String,
            trim: true,
            maxlength: 150,
            default: ""
        },

        phone: {
            type: String,
            trim: true,
            maxlength: 40,
            default: ""
        },

        email: {
            type: String,
            trim: true,
            lowercase: true,
            maxlength: 254,
            default: ""
        },

        notes: {
            type: String,
            trim: true,
            maxlength: 1000,
            default: ""
        },

        active: {
            type: Boolean,
            default: true
        },

        factoryTemplateState: {
            activeTemplateId: {
                type: mongoose.Schema.Types.ObjectId,
                ref: "FactoryTemplate",
                default: null
            },

            activeVersion: {
                type: Number,
                default: null
            },

            history: {
                type: [{
                    _id: false,

                    template: {
                        type: mongoose.Schema.Types.ObjectId,
                        ref: "FactoryTemplate",
                        required: true
                    },

                    version: {
                        type: Number,
                        required: true
                    },

                    activatedAt: {
                        type: Date,
                        required: true
                    },

                    activatedBy: {
                        type: mongoose.Schema.Types.ObjectId,
                        ref: "User",
                        required: true
                    }
                }],

                default: []
            }
        },

        createdBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true,
            immutable: true
        },

        updatedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true
        }
    },
    {
        timestamps: true
    }
);

supplierSchema.index(
    {
        store: 1,
        nameKey: 1
    },
    {
        unique: true,
        name: "supplier_store_name_unique"
    }
);

supplierSchema.index({
    store: 1,
    active: 1,
    nameKey: 1
});



// =====================================
// CONFIGURACAO DE EMAIL DE COMPRAS
// =====================================

supplierSchema.add({

    factoryOrderEmail: {

        type: new mongoose.Schema({

            recipient: {

                type: String,

                trim: true,

                maxlength: 254,

                default: ""
            },

            cc: {

                type: [String],

                default: [],

                validate: {

                    validator: values =>
                        values.length <= 5,

                    message:
                        "Limite de cinco destinatários em cópia."
                }
            },

            replyTo: {

                type: String,

                trim: true,

                maxlength: 254,

                default: ""
            },

            revision: {

                type: Number,

                default: 0,

                min: 0,

                validate: Number.isSafeInteger
            },

            updatedAt: {

                type: Date,

                default: null
            },

            updatedBy: {

                type: mongoose.Schema.Types.ObjectId,

                ref: "User",

                default: null
            }

        }, {
            _id: false
        }),

        default: undefined
    }
});


supplierSchema.add({

    factoryCostSyncRevision: {

        type: Number,

        default: 0,

        min: 0,

        select: false
    }
});

module.exports = mongoose.model(
    "Supplier",
    supplierSchema
);

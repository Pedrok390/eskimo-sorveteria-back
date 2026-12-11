
const mongoose = require("mongoose");

const customPromotionSchema = new mongoose.Schema(
    {
        promotionalPrice: {
            type: Number,
            default: null,
            min: 0
        },

        minimumQuantity: {
            type: Number,
            default: 0,
            min: 0,
            validate: Number.isSafeInteger
        }
    },
    { _id: false }
);

const commercialModesSchema = new mongoose.Schema(
    {
        price: {
            type: String,
            enum: ["category", "individual"],
            default: "individual"
        },

        costPrice: {
            type: String,
            enum: ["category", "individual"],
            default: "individual"
        },

        minimumStock: {
            type: String,
            enum: ["category", "individual"],
            default: "individual"
        }
    },
    { _id: false }
);

const storeProductSchema = new mongoose.Schema(
    {
        store: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Store",
            required: true
        },

        product: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Product",
            required: true
        },

        price: {
            type: Number,
            required: true,
            min: 0
        },

        costPrice: {
            type: Number,
            default: 0,
            min: 0
        },

        stock: {
            type: Number,
            default: 0,
            min: 0
        },

        reservedStock: {
            type: Number,
            default: 0,
            min: 0,
            validate: Number.isSafeInteger
        },

        minimumStock: {
            type: Number,
            default: 0,
            min: 0
        },

        available: {
            type: Boolean,
            default: true
        },

        availableOnline: {
            type: Boolean,
            default: true
        },

        commercialModes: {
            type: commercialModesSchema,
            default: undefined
        },

        promotionMode: {
            type: String,
            enum: [
                "legacy",
                "category",
                "custom"
            ]
        },

        customPromotion: {
            type: customPromotionSchema,
            default: undefined
        }
    },
    {
        timestamps: true
    }
);

// Novos produtos herdam a promoção da categoria.
// Produtos antigos mantêm o comportamento anterior.

storeProductSchema.pre("validate", function () {
    if (
        this.isNew &&
        this.promotionMode === undefined
    ) {
        this.promotionMode = "category";
    }
});

storeProductSchema.index(
    {
        store: 1,
        product: 1
    },
    {
        unique: true
    }
);

storeProductSchema.add({

    factoryCostSyncRevision: {

        type: Number,

        default: 0,

        min: 0,

        select: false
    }
});

module.exports = mongoose.model(
    "StoreProduct",
    storeProductSchema
);

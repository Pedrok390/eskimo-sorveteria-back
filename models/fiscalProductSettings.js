const mongoose = require("mongoose");

const {
    PROFILE_FIELDS
} = require("../utils/fiscalProductSettings");

const options = {
    _id: false,
    id: false,
    strict: "throw"
};

const profileSchema = new mongoose.Schema({
    profileId: { type: String, required: true },
    name: { type: String, required: true, maxlength: 100 },

    ...Object.fromEntries(
        Object.keys(PROFILE_FIELDS).map(field => [
            field,
            { type: String, default: "", maxlength: 20 }
        ])
    )
}, options);

const categoryRuleSchema = new mongoose.Schema({
    category: { type: String, required: true },
    profileId: { type: String, required: true }
}, options);

const productRuleSchema = new mongoose.Schema({
    storeProductId: { type: String, required: true },
    profileId: { type: String, default: "" },
    gtin: { type: String, default: "", maxlength: 14 }
}, options);

const schema = new mongoose.Schema({
    store: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Store",
        required: true,
        immutable: true
    },

    revision: {
        type: Number,
        default: 0,
        min: 0,
        validate: Number.isSafeInteger
    },

    profiles: { type: [profileSchema], default: [] },

    categoryRules: {
        type: [categoryRuleSchema],
        default: []
    },

    productRules: {
        type: [productRuleSchema],
        default: []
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
}, {
    timestamps: true,
    strict: "throw"
});

schema.index(
    { store: 1 },
    { unique: true, name: "fiscal_product_settings_store_unique" }
);

module.exports = mongoose.model(
    "FiscalProductSettings",
    schema
);

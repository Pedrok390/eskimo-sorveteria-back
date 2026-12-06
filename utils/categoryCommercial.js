
const Category = require("../models/categories");
const StoreCategory = require("../models/storeCategories");
const StoreProduct = require("../models/storeProducts");
const Product = require("../models/products");

const FIELDS = [
    "price",
    "costPrice",
    "minimumStock"
];

const LABELS = {
    price: "Preço de venda",
    costPrice: "Preço de custo",
    minimumStock: "Estoque mínimo"
};

function fail(message, statusCode = 400) {
    const error = new Error(message);
    error.statusCode = statusCode;
    throw error;
}

// =====================================
// VALIDAÇÃO
// =====================================

function normalizeValue(value, field) {
    if (value === null) {
        return null;
    }

    if (
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        value < 0
    ) {
        fail(`${LABELS[field]} inválido`);
    }

    if (field === "minimumStock") {
        if (!Number.isSafeInteger(value)) {
            fail("Estoque mínimo deve ser inteiro");
        }

        return value;
    }

    const cents = Math.round(value * 100);

    if (
        !Number.isSafeInteger(cents) ||
        Math.abs(value * 100 - cents) > 0.000001
    ) {
        fail(`${LABELS[field]}: utilize até duas casas decimais`);
    }

    return cents / 100;
}

function getModes(record) {
    return Object.fromEntries(
        FIELDS.map(field => [
            field,

            record?.commercialModes?.[field] === "category"
                ? "category"
                : "individual"
        ])
    );
}

function getDefaults(category) {
    return Object.fromEntries(
        FIELDS.map(field => [
            field,
            category?.commercial?.[field] ?? null
        ])
    );
}

// =====================================
// GARANTIR ÍNDICES
// =====================================

let indexPromise;

function ensureCategoryIndexes() {
    if (!indexPromise) {
        indexPromise = Promise.all([
            Category.collection.createIndex(
                { name: 1 },
                { unique: true }
            ),

            StoreCategory.collection.createIndex(
                { store: 1, category: 1 },
                { unique: true }
            )
        ]).catch(error => {
            indexPromise = null;
            throw error;
        });
    }

    return indexPromise;
}

// =====================================
// REGISTRAR E BLOQUEAR CONFIGURAÇÃO
// =====================================

async function lockCategory({
    storeId,
    categoryName,
    session
}) {
    const category = await Category.findOneAndUpdate(
        { name: categoryName },
        {
            $setOnInsert: {
                name: categoryName
            }
        },
        {
            upsert: true,
            new: true,
            runValidators: true,
            session
        }
    );

    await StoreCategory.updateOne(
        {
            store: storeId,
            category: category._id
        },
        {
            $setOnInsert: {
                store: storeId,
                category: category._id
            }
        },
        {
            upsert: true,
            setDefaultsOnInsert: true,
            runValidators: true,
            session
        }
    );

    // Força um conflito de escrita caso a categoria
    // esteja sendo alterada simultaneamente.
    // A transação poderá ser repetida pelo MongoDB.

    return StoreCategory.findOneAndUpdate(
        {
            store: storeId,
            category: category._id
        },
        {
            $inc: {
                commercialRevision: 1
            }
        },
        {
            new: true,
            session,
            runValidators: true
        }
    );
}

// =====================================
// RESOLVER CAMPOS COMERCIAIS
// =====================================

function resolveCommercial({
    record,
    category,
    input = {},
    requestedModes = {}
}) {
    const defaults = getDefaults(category);
    const previousModes = getModes(record);

    const modes = {};
    const values = {};

    for (const field of FIELDS) {
        const mode =
            requestedModes[field] ??
            (
                record

                    ? previousModes[field]

                    : defaults[field] !== null
                        ? "category"
                        : "individual"
            );

        if (!["category", "individual"].includes(mode)) {
            fail(`${LABELS[field]}: configuração inválida`);
        }

        modes[field] = mode;

        if (mode === "category") {
            if (defaults[field] === null) {
                fail(
                    `A categoria não possui ${LABELS[field].toLowerCase()} padrão.`
                );
            }

            values[field] = normalizeValue(
                defaults[field],
                field
            );

            continue;
        }

        const value =
            input[field] ??
            record?.[field] ??
            (
                field === "price"
                    ? null
                    : 0
            );

        if (value === null) {
            fail(`${LABELS[field]} é obrigatório`);
        }

        values[field] = normalizeValue(
            value,
            field
        );
    }

    return {
        ...values,
        commercialModes: modes
    };
}

// =====================================
// COMPATIBILIDADE COM PRODUCT.PRICE
// =====================================

async function syncLegacyPrice(record, session) {
    const storeCount = await StoreProduct
        .countDocuments({
            product: record.product
        })
        .session(session);

    // Evita substituir o preço global quando existem
    // preços diferentes em múltiplas unidades.

    if (storeCount !== 1) return;

    await Product.updateOne(
        { _id: record.product },
        {
            $set: {
                price: record.price
            }
        },
        {
            session,
            runValidators: true
        }
    );
}

module.exports = {
    FIELDS,
    LABELS,
    fail,
    normalizeValue,
    getModes,
    getDefaults,
    ensureCategoryIndexes,
    lockCategory,
    resolveCommercial,
    syncLegacyPrice
};

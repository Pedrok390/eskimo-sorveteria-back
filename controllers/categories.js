
const mongoose = require("mongoose");

const Category = require("../models/categories");
const StoreCategory = require("../models/storeCategories");
const StoreProduct = require("../models/storeProducts");

const PROMOTION_MODES = [
    "legacy",
    "category",
    "custom"
];

const EMPTY_PROMOTION = {
    promotionalPrice: null,
    minimumQuantity: 0
};

// =====================================
// VALIDAÇÕES
// =====================================

function fail(message, statusCode = 400) {
    const error = new Error(message);
    error.statusCode = statusCode;
    throw error;
}

function handleError(error, res, next) {
    if (error.statusCode) {
        return res.status(error.statusCode).json({
            message: error.message
        });
    }

    if (error.code === 11000) {
        return res.status(409).json({
            message:
                "Cadastro alterado por outra operação. " +
                "Atualize e tente novamente."
        });
    }

    if (
        error.name === "ValidationError" ||
        error.name === "CastError"
    ) {
        return res.status(400).json({
            message: "Dados da categoria inválidos"
        });
    }

    return next(error);
}

function normalizePromotion(input) {
    if (input === null || input === undefined) {
        return { ...EMPTY_PROMOTION };
    }

    if (
        typeof input !== "object" ||
        Array.isArray(input)
    ) {
        fail("Configuração promocional inválida");
    }

    const price =
        input.promotionalPrice ?? 0;

    const quantity =
        input.minimumQuantity ?? 0;

    if (
        typeof price !== "number" ||
        !Number.isFinite(price) ||
        price < 0 ||
        !Number.isSafeInteger(Math.round(price * 100)) ||
        Math.abs(
            price * 100 - Math.round(price * 100)
        ) > 0.000001
    ) {
        fail("Preço promocional inválido");
    }

    if (
        !Number.isSafeInteger(quantity) ||
        quantity < 0
    ) {
        fail("Quantidade mínima inválida");
    }

    // Qualquer campo zerado desativa a promoção.

    if (price === 0 || quantity === 0) {
        return { ...EMPTY_PROMOTION };
    }

    return {
        promotionalPrice: price,
        minimumQuantity: quantity
    };
}

function normalizeSettings(body, creating = false) {
    const settings = {};

    if (creating || body.description !== undefined) {
        const description = body.description ?? "";

        if (
            typeof description !== "string" ||
            description.trim().length > 500
        ) {
            fail("Descrição inválida");
        }

        settings.description = description.trim();
    }

    // =====================================
    // PRIORIDADE DE EXIBIÇÃO
    // =====================================

    if (creating || body.sortOrder !== undefined) {
        const sortOrder = body.sortOrder ?? 0;

        if (
            !Number.isSafeInteger(sortOrder) ||
            sortOrder < 0 ||
            sortOrder > 9999
        ) {
            fail(
                "Prioridade de exibição inválida. " +
                "Informe um número inteiro entre 0 e 9999."
            );
        }

        settings.sortOrder = sortOrder;
    }

    if (creating || body.promotion !== undefined) {
        settings.promotion = normalizePromotion(
            body.promotion
        );
    }

    return settings;
}

function normalizeProductUpdates(input) {
    if (input === undefined) return [];

    if (!Array.isArray(input)) {
        fail("Lista de produtos inválida");
    }

    const ids = new Set();

    return input.map(item => {
        if (
            !item ||
            typeof item.storeProductId !== "string" ||
            !mongoose.isValidObjectId(item.storeProductId) ||
            !PROMOTION_MODES.includes(item.promotionMode)
        ) {
            fail("Configuração de produto inválida");
        }

        const id = item.storeProductId;

        if (ids.has(id)) {
            fail("Produto duplicado na configuração");
        }

        ids.add(id);

        return {
            storeProductId: id,

            promotionMode: item.promotionMode,

            customPromotion:
                item.promotionMode === "custom"
                    ? normalizePromotion(item.customPromotion)
                    : undefined
        };
    });
}

// =====================================
// ORDENAÇÃO POR PRIORIDADE
// =====================================

function compareCategories(a, b) {
    const priorityA = a.sortOrder ?? 0;
    const priorityB = b.sortOrder ?? 0;

    // Maior número = maior prioridade.
    // Em caso de empate, utilizar ordem alfabética.

    return (
        priorityB - priorityA ||
        a.name.localeCompare(b.name, "pt-BR")
    );
}

// =====================================
// GARANTIR ÍNDICES
// =====================================

let indexPromise = null;

function ensureIndexes() {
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
// PRODUTOS AGRUPADOS POR CATEGORIA
// =====================================

async function getGroupedProducts(storeId, session) {
    let query = StoreProduct.find({
        store: storeId
    })
        .select(
            "product price promotionMode customPromotion"
        )
        .populate("product", "name category")
        .lean();

    if (session) {
        query = query.session(session);
    }

    const records = await query;
    const grouped = new Map();

    for (const record of records) {
        const name = record.product?.category;

        if (
            typeof name !== "string" ||
            !name.trim()
        ) {
            continue;
        }

        if (!grouped.has(name)) {
            grouped.set(name, []);
        }

        grouped.get(name).push({
            storeProductId: String(record._id),

            productId: String(record.product._id),

            name: record.product.name,

            price: record.price,

            promotionMode:
                record.promotionMode || "legacy",

            customPromotion:
                record.customPromotion || {
                    ...EMPTY_PROMOTION
                }
        });
    }

    // Produtos da mesma categoria permanecem
    // organizados alfabeticamente.

    for (const products of grouped.values()) {
        products.sort((a, b) =>
            a.name.localeCompare(b.name, "pt-BR")
        );
    }

    return grouped;
}

// =====================================
// REGISTRAR CATEGORIA
// =====================================

async function registerCategory({
    storeId,
    name,
    settings = {},
    session
}) {
    const category = await Category.findOneAndUpdate(
        { name },
        { $setOnInsert: { name } },
        {
            upsert: true,
            new: true,
            runValidators: true,
            session
        }
    );

    const result = await StoreCategory.updateOne(
        {
            store: storeId,
            category: category._id
        },
        {
            $setOnInsert: {
                store: storeId,
                category: category._id,
                ...settings
            }
        },
        {
            upsert: true,
            runValidators: true,
            setDefaultsOnInsert: true,
            session
        }
    );

    return result.upsertedCount === 1;
}

// =====================================
// ATUALIZAR PRODUTOS PARTICIPANTES
// =====================================

async function applyProductUpdates({
    storeId,
    categoryName,
    updates,
    session
}) {
    if (updates.length === 0) return;

    const grouped = await getGroupedProducts(
        storeId,
        session
    );

    const products =
        grouped.get(categoryName) || [];

    const validIds = new Set(
        products.map(item => item.storeProductId)
    );

    for (const update of updates) {
        if (!validIds.has(update.storeProductId)) {
            fail(
                "Um produto não pertence mais à categoria. " +
                "Atualize a listagem.",
                409
            );
        }

        const changes = {
            $set: {
                promotionMode: update.promotionMode
            }
        };

        if (update.promotionMode === "custom") {
            changes.$set.customPromotion =
                update.customPromotion;
        } else {
            changes.$unset = {
                customPromotion: 1
            };
        }

        const result = await StoreProduct.updateOne(
            {
                _id: update.storeProductId,
                store: storeId
            },
            changes,
            {
                session,
                runValidators: true
            }
        );

        if (result.matchedCount !== 1) {
            fail("Produto não encontrado", 409);
        }
    }
}

// =====================================
// SERIALIZAR CATEGORIA
// =====================================

function serializeCategory(name, record, products, owner) {
    return {
        _id: record ? String(record._id) : null,

        categoryId: record
            ? String(record.category._id)
            : null,

        name,

        description: record?.description || "",

        sortOrder: record?.sortOrder ?? 0,

        registered: Boolean(record),

        productCount: products.length,

        promotion:
            record?.promotion || {
                ...EMPTY_PROMOTION
            },

        inheritedCount: products.filter(
            item => item.promotionMode === "category"
        ).length,

        customCount: products.filter(
            item => item.promotionMode === "custom"
        ).length,

        legacyCount: products.filter(
            item => item.promotionMode === "legacy"
        ).length,

        ...(owner && { products })
    };
}

// =====================================
// LISTAR CATEGORIAS
// =====================================

module.exports.getCategories = async (req, res, next) => {
    try {
        const storeId = req.store._id;

        const grouped = await getGroupedProducts(
            storeId
        );

        const registered = await StoreCategory.find({
            store: storeId
        })
            .populate("category", "name")
            .lean();

        const owner =
            req.currentUser.role === "owner";

        const categories = new Map();

        for (const [name, products] of grouped) {
            categories.set(
                name,
                serializeCategory(
                    name,
                    null,
                    products,
                    owner
                )
            );
        }

        for (const record of registered) {
            if (!record.category) continue;

            const name = record.category.name;

            categories.set(
                name,
                serializeCategory(
                    name,
                    record,
                    grouped.get(name) || [],
                    owner
                )
            );
        }

        // Ordenar da maior para a menor prioridade.

        const result = [...categories.values()]
            .sort(compareCategories);

        res.set("Cache-Control", "no-store");

        return res.status(200).json({
            categories: result
        });

    } catch (error) {
        return handleError(error, res, next);
    }
};

// =====================================
// CADASTRAR CATEGORIA
// =====================================

module.exports.createCategory = async (req, res, next) => {
    let session = null;

    try {
        const body = req.body || {};
        const storeId = req.store._id;

        if (
            typeof body.name !== "string" ||
            !body.name.trim()
        ) {
            fail("Informe o nome da categoria");
        }

        const settings = normalizeSettings(
            body,
            true
        );

        const updates = normalizeProductUpdates(
            body.productUpdates
        );

        await ensureIndexes();

        session = await mongoose.startSession();

        await session.withTransaction(async () => {
            const grouped = await getGroupedProducts(
                storeId,
                session
            );

            const name = grouped.has(body.name)
                ? body.name
                : body.name.trim();

            if (
                !grouped.has(name) &&
                name.length > 120
            ) {
                fail("Nome da categoria muito longo");
            }

            const created = await registerCategory({
                storeId,
                name,
                settings,
                session
            });

            if (!created) {
                fail(
                    "Esta categoria já está registrada na unidade",
                    409
                );
            }

            await applyProductUpdates({
                storeId,
                categoryName: name,
                updates,
                session
            });
        });

        return res.status(201).json({
            message: "Categoria cadastrada com sucesso"
        });

    } catch (error) {
        return handleError(error, res, next);

    } finally {
        if (session) {
            await session.endSession();
        }
    }
};

// =====================================
// IMPORTAR CATEGORIAS ANTIGAS
// =====================================

module.exports.importCategories = async (req, res, next) => {
    let session = null;

    try {
        const storeId = req.store._id;

        await ensureIndexes();

        session = await mongoose.startSession();

        let imported = 0;
        let total = 0;

        await session.withTransaction(async () => {
            imported = 0;

            const grouped = await getGroupedProducts(
                storeId,
                session
            );

            total = grouped.size;

            for (const name of grouped.keys()) {
                const created = await registerCategory({
                    storeId,
                    name,
                    session
                });

                if (created) {
                    imported += 1;
                }
            }
        });

        return res.status(200).json({
            message: `${imported} categoria(s) importada(s)`,
            imported,
            total
        });

    } catch (error) {
        return handleError(error, res, next);

    } finally {
        if (session) {
            await session.endSession();
        }
    }
};

// =====================================
// EDITAR CATEGORIA
// =====================================

module.exports.updateCategory = async (req, res, next) => {
    let session = null;

    try {
        const { storeCategoryId } = req.params;
        const storeId = req.store._id;
        const body = req.body || {};

        if (!mongoose.isValidObjectId(storeCategoryId)) {
            fail("ID da categoria inválido");
        }

        if (body.name !== undefined) {
            fail("A alteração de nome ainda não está disponível");
        }

        const settings = normalizeSettings(body);

        const updates = normalizeProductUpdates(
            body.productUpdates
        );

        if (
            Object.keys(settings).length === 0 &&
            updates.length === 0
        ) {
            fail("Nenhuma configuração informada");
        }

        session = await mongoose.startSession();

        await session.withTransaction(async () => {
            const record = await StoreCategory.findOne({
                _id: storeCategoryId,
                store: storeId
            })
                .session(session)
                .populate("category");

            if (!record || !record.category) {
                fail(
                    "Categoria não encontrada nesta unidade",
                    404
                );
            }

            if (Object.keys(settings).length > 0) {
                record.set(settings);

                await record.save({ session });
            }

            await applyProductUpdates({
                storeId,
                categoryName: record.category.name,
                updates,
                session
            });
        });

        return res.status(200).json({
            message: "Categoria atualizada com sucesso"
        });

    } catch (error) {
        return handleError(error, res, next);

    } finally {
        if (session) {
            await session.endSession();
        }
    }
};

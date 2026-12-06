
const mongoose = require("mongoose");

const StoreCategory = require("../models/storeCategories");
const StoreProduct = require("../models/storeProducts");
const Product = require("../models/products");

const {
    FIELDS,
    LABELS,
    fail,
    normalizeValue,
    getModes,
    getDefaults,
    syncLegacyPrice
} = require("../utils/categoryCommercial");

function handleError(error, res, next) {
    if (error.statusCode) {
        return res.status(error.statusCode).json({
            message: error.message
        });
    }

    if (
        error.name === "ValidationError" ||
        error.name === "CastError"
    ) {
        return res.status(400).json({
            message: "Configuração comercial inválida"
        });
    }

    return next(error);
}

// =====================================
// LOCALIZAR CATEGORIA
// =====================================

async function findCategory(storeId, categoryId, session) {
    if (!mongoose.isValidObjectId(categoryId)) {
        fail("ID da categoria inválido");
    }

    const query = StoreCategory.findOne({
        _id: categoryId,
        store: storeId
    }).populate("category", "name");

    if (session) {
        query.session(session);
    }

    const category = await query;

    if (!category || !category.category) {
        fail("Categoria não encontrada nesta unidade", 404);
    }

    return category;
}

// =====================================
// PRODUTOS DA CATEGORIA
// =====================================

async function findProducts(storeId, name, session) {
    const productQuery = Product.find({
        category: name
    }).select("_id name");

    if (session) {
        productQuery.session(session);
    }

    const products = await productQuery.lean();

    const names = new Map(
        products.map(product => [
            String(product._id),
            product.name
        ])
    );

    const query = StoreProduct.find({
        store: storeId,
        product: {
            $in: products.map(product => product._id)
        }
    });

    if (session) {
        query.session(session);
    }

    const records = await query;

    return records.map(record => ({
        record,
        name: names.get(String(record.product))
    }));
}

// =====================================
// CONSULTAR CONFIGURAÇÕES
// =====================================

module.exports.getCommercial = async (req, res, next) => {
    try {
        const storeId = req.store._id;

        const category = await findCategory(
            storeId,
            req.params.storeCategoryId
        );

        const products = await findProducts(
            storeId,
            category.category.name
        );

        res.set("Cache-Control", "no-store");

        return res.json({
            storeId: String(storeId),

            storeCategoryId: String(category._id),

            categoryName: category.category.name,

            commercial: getDefaults(category),

            revision:
                category.commercialRevision ?? 0,

            products: products
                .map(({ record, name }) => ({
                    storeProductId: String(record._id),

                    productId: String(record.product),

                    name,

                    price: record.price,

                    costPrice: record.costPrice ?? 0,

                    minimumStock: record.minimumStock ?? 0,

                    commercialModes: getModes(record)
                }))
                .sort((a, b) =>
                    a.name.localeCompare(b.name, "pt-BR")
                )
        });

    } catch (error) {
        return handleError(error, res, next);
    }
};

// =====================================
// VALIDAR VALORES PADRÃO
// =====================================

function normalizeCommercial(input) {
    if (
        !input ||
        typeof input !== "object" ||
        Array.isArray(input)
    ) {
        fail("Configuração comercial inválida");
    }

    return Object.fromEntries(
        FIELDS.map(field => [
            field,
            normalizeValue(
                input[field] ?? null,
                field
            )
        ])
    );
}

// =====================================
// VALIDAR VÍNCULOS DOS PRODUTOS
// =====================================

function normalizeSelections(input, commercial) {
    if (
        !Array.isArray(input) ||
        input.length > 1000
    ) {
        fail("Lista de produtos inválida ou muito extensa");
    }

    const selections = new Map();

    for (const item of input) {
        if (
            !item ||
            typeof item.storeProductId !== "string" ||
            !mongoose.isValidObjectId(item.storeProductId)
        ) {
            fail("Produto inválido");
        }

        const id = item.storeProductId.toLowerCase();

        if (selections.has(id)) {
            fail("Produto duplicado na operação");
        }

        const modes = {};
        const expectedModes = {};
        const expected = {};

        for (const field of FIELDS) {
            const mode = item.commercialModes?.[field];

            const oldMode = item.expectedModes?.[field];

            if (
                !["category", "individual"].includes(mode) ||
                !["category", "individual"].includes(oldMode)
            ) {
                fail("Modalidade comercial inválida");
            }

            if (
                mode === "category" &&
                commercial[field] === null
            ) {
                fail(
                    `Defina o valor padrão de ${LABELS[field]} ` +
                    "ou desvincule os produtos deste campo."
                );
            }

            const value = item.expected?.[field];

            if (
                typeof value !== "number" ||
                !Number.isFinite(value) ||
                value < 0
            ) {
                fail("Valor original inválido");
            }

            modes[field] = mode;

            expectedModes[field] = oldMode;

            expected[field] = value;
        }

        selections.set(id, {
            commercialModes: modes,
            expectedModes,
            expected
        });
    }

    return selections;
}

// =====================================
// SALVAR CONFIGURAÇÕES E VÍNCULOS
// =====================================

module.exports.updateCommercial = async (req, res, next) => {
    let session;

    try {
        const storeId = req.store._id;
        const body = req.body || {};

        if (
            !Number.isSafeInteger(body.revision) ||
            body.revision < 0
        ) {
            fail("Versão da configuração inválida");
        }

        const commercial = normalizeCommercial(
            body.commercial
        );

        const selections = normalizeSelections(
            body.selections,
            commercial
        );

        session = await mongoose.startSession();

        let updatedProducts = 0;

        await session.withTransaction(async () => {
            updatedProducts = 0;

            const category = await findCategory(
                storeId,
                req.params.storeCategoryId,
                session
            );

            const revision =
                category.commercialRevision ?? 0;

            if (revision !== body.revision) {
                fail(
                    "A categoria foi alterada por outra operação. " +
                    "Feche e abra novamente o formulário.",
                    409
                );
            }

            // Gravar a categoria antes dos produtos,
            // compartilhando o controle de concorrência
            // com o cadastro e a edição de produtos.

            category.commercial = commercial;

            category.commercialRevision =
                revision + 1;

            await category.save({ session });

            const products = await findProducts(
                storeId,
                category.category.name,
                session
            );

            if (products.length !== selections.size) {
                fail(
                    "A lista de produtos da categoria mudou. " +
                    "Atualize o formulário.",
                    409
                );
            }

            // Validar toda a seleção antes de atualizar.

            for (const { record, name } of products) {
                const selection = selections.get(
                    String(record._id)
                );

                if (!selection) {
                    fail("A lista de produtos mudou", 409);
                }

                const currentModes = getModes(record);

                for (const field of FIELDS) {
                    if (
                        (record[field] ?? 0) !==
                            selection.expected[field] ||

                        currentModes[field] !==
                            selection.expectedModes[field]
                    ) {
                        fail(
                            `${name}: ${LABELS[field]} foi alterado. ` +
                            "Atualize o formulário.",
                            409
                        );
                    }
                }
            }

            // Aplicar valores padrão aos campos vinculados.
            // Campos individuais mantêm o valor atual.

            for (const { record } of products) {
                const selection = selections.get(
                    String(record._id)
                );

                const previousModes = getModes(record);

                const nextModes = selection.commercialModes;

                const modesChanged = FIELDS.some(field =>
                    previousModes[field] !== nextModes[field]
                );

                if (modesChanged) {
                    record.commercialModes = nextModes;
                }

                for (const field of FIELDS) {
                    if (nextModes[field] === "category") {
                        record[field] = commercial[field];
                    }
                }

                if (!record.isModified()) {
                    continue;
                }

                const priceChanged =
                    record.isModified("price");

                await record.save({ session });

                if (priceChanged) {
                    await syncLegacyPrice(record, session);
                }

                updatedProducts += 1;
            }
        });

        return res.json({
            message:
                `Configurações salvas. ${updatedProducts} produto(s) atualizado(s).`,

            updatedProducts
        });

    } catch (error) {
        return handleError(error, res, next);

    } finally {
        if (session) {
            await session.endSession();
        }
    }
};

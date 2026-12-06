
const mongoose = require("mongoose");

const Product = require("../models/products");
const Store = require("../models/stores");
const StoreProduct = require("../models/storeProducts");
const StockMovement = require("../models/stockMovements");

const uploadImage = require("../utils/uploadImage");
const cloudinary = require("../utils/cloudinary");

const {
    FIELDS,
    fail,
    normalizeValue,
    ensureCategoryIndexes,
    lockCategory,
    resolveCommercial
} = require("../utils/categoryCommercial");

const GLUTEN_OPTIONS = [
    "CONTÉM GLÚTEN",
    "NÃO CONTÉM GLÚTEN",
    "PODE CONTER GLÚTEN"
];

const NUTRIENTS = [
    "energy",
    "carbohydrates",
    "totalSugars",
    "addedSugars",
    "proteins",
    "totalFat",
    "saturatedFat",
    "transFat",
    "fiber",
    "sodium"
];

// =====================================
// VALIDAÇÕES
// =====================================

function parseJson(value, field) {
    if (typeof value !== "string") return value;

    try {
        return JSON.parse(value);
    } catch {
        fail(`${field}: formato inválido`);
    }
}

function requiredText(value, field) {
    if (typeof value !== "string" || !value.trim()) {
        fail(`${field} é obrigatório`);
    }

    return value.trim();
}

function optionalText(value, field) {
    if (typeof value !== "string") {
        fail(`${field} inválido`);
    }

    return value.trim();
}

function numberValue(value, field, integer = false) {
    if (
        !["number", "string"].includes(typeof value) ||
        String(value).trim() === ""
    ) {
        fail(`${field} inválido`);
    }

    const number = Number(value);

    if (
        !Number.isFinite(number) ||
        number < 0 ||
        number > Number.MAX_SAFE_INTEGER ||
        (integer && !Number.isSafeInteger(number))
    ) {
        fail(`${field} inválido`);
    }

    return number;
}

function moneyValue(value, field) {
    const number = numberValue(value, field);
    const cents = Math.round(number * 100);

    if (
        !Number.isSafeInteger(cents) ||
        Math.abs(number * 100 - cents) > 0.000001
    ) {
        fail(`${field}: informe até duas casas decimais`);
    }

    return cents / 100;
}

function booleanValue(value, field) {
    if (value === true || value === "true") {
        return true;
    }

    if (value === false || value === "false") {
        return false;
    }

    fail(`${field} inválido`);
}

function optionalNumber(value, field) {
    if (
        value === undefined ||
        value === null ||
        value === ""
    ) {
        return null;
    }

    return numberValue(value, field);
}

// =====================================
// INFORMAÇÕES NUTRICIONAIS
// =====================================

function normalizeNutrition(input) {
    const nutrition = parseJson(
        input,
        "Informações nutricionais"
    );

    if (
        !nutrition ||
        typeof nutrition !== "object" ||
        Array.isArray(nutrition)
    ) {
        fail("Informações nutricionais inválidas");
    }

    const amount = optionalNumber(
        nutrition.portion?.amount,
        "Porção"
    );

    if (amount !== null && amount <= 0) {
        fail("A porção deve ser maior que zero");
    }

    const unit = nutrition.portion?.unit || "g";

    if (!["g", "ml", "unidade"].includes(unit)) {
        fail("Unidade da porção inválida");
    }

    const values = Object.fromEntries(
        NUTRIENTS.map(nutrient => {
            const data =
                nutrition.values?.[nutrient] || {};

            return [
                nutrient,
                {
                    per100g: optionalNumber(
                        data.per100g,
                        nutrient
                    ),

                    perPortion: optionalNumber(
                        data.perPortion,
                        nutrient
                    ),

                    dailyValue: optionalNumber(
                        data.dailyValue,
                        nutrient
                    )
                }
            ];
        })
    );

    const hasValues = Object.values(values).some(
        item => Object.values(item).some(
            value => value !== null
        )
    );

    if (hasValues && amount === null) {
        fail("Informe a porção dos valores nutricionais");
    }

    return {
        portion: {
            amount,
            unit,

            description: optionalText(
                nutrition.portion?.description || "",
                "Descrição da porção"
            )
        },

        values
    };
}

// =====================================
// PROMOÇÃO OPCIONAL
// =====================================

function normalizePromotion(input, quantityField) {
    const data = parseJson(input, "Promoção");

    if (data == null) {
        return {
            promotionalPrice: null,
            [quantityField]: 0
        };
    }

    if (
        typeof data !== "object" ||
        Array.isArray(data)
    ) {
        fail("Promoção inválida");
    }

    const price =
        data.promotionalPrice == null ||
        data.promotionalPrice === ""

            ? 0

            : moneyValue(
                data.promotionalPrice,
                "Preço promocional"
            );

    const quantity =
        data[quantityField] == null ||
        data[quantityField] === ""

            ? 0

            : numberValue(
                data[quantityField],
                "Quantidade mínima",
                true
            );

    if (price === 0 || quantity === 0) {
        return {
            promotionalPrice: null,
            [quantityField]: 0
        };
    }

    return {
        promotionalPrice: price,
        [quantityField]: quantity
    };
}

// =====================================
// MODALIDADES COMERCIAIS
// =====================================

function normalizeModes(input) {
    if (input === undefined) return {};

    const modes = parseJson(
        input,
        "Modalidades comerciais"
    );

    if (
        !modes ||
        typeof modes !== "object" ||
        Array.isArray(modes)
    ) {
        fail("Modalidades comerciais inválidas");
    }

    for (const [field, mode] of Object.entries(modes)) {
        if (
            !FIELDS.includes(field) ||
            !["category", "individual"].includes(mode)
        ) {
            fail("Modalidade comercial inválida");
        }
    }

    return modes;
}

// =====================================
// NORMALIZIZAR DADOS DO PRODUTO
// =====================================

function normalizeProduct(body, creating = false) {
    const general = {};
    const commercial = {};
    const settings = {};

    for (const field of ["name", "category"]) {
        if (creating || body[field] !== undefined) {
            general[field] = requiredText(
                body[field],
                field === "name" ? "Nome" : "Categoria"
            );
        }
    }

    for (const field of FIELDS) {
        if (body[field] !== undefined) {
            commercial[field] = normalizeValue(
                numberValue(
                    body[field],
                    field,
                    field === "minimumStock"
                ),
                field
            );
        }
    }

    if (body.stock !== undefined) {
        if (!creating) {
            fail(
                "Utilize o módulo de movimentações " +
                "para alterar o estoque"
            );
        }

        settings.stock = numberValue(
            body.stock,
            "Estoque inicial",
            true
        );
    }

    for (const field of ["available", "availableOnline"]) {
        if (body[field] !== undefined) {
            settings[field] = booleanValue(
                body[field],
                field
            );
        }
    }

    for (const field of ["description", "ingredients"]) {
        if (body[field] !== undefined) {
            general[field] = optionalText(
                body[field],
                field
            );
        }
    }

    if (body.gluten !== undefined) {
        if (!GLUTEN_OPTIONS.includes(body.gluten)) {
            fail("Informação de glúten inválida");
        }

        general.gluten = body.gluten;
    }

    if (creating && !general.gluten) {
        fail("Informe a presença de glúten");
    }

    if (body.allergy !== undefined) {
        const allergy = parseJson(
            body.allergy,
            "Alergênicos"
        );

        if (
            !Array.isArray(allergy) ||
            !allergy.every(item =>
                typeof item === "string" &&
                item.trim()
            )
        ) {
            fail("Informações de alergênicos inválidas");
        }

        general.allergy = [
            ...new Set(
                allergy.map(item => item.trim())
            )
        ];
    }

    if (body.nutrition !== undefined) {
        general.nutrition = normalizeNutrition(
            body.nutrition
        );
    }

    // Compatibilidade com dados antigos.
    // O formulário novo utiliza customPromotion.

    if (body.sale !== undefined) {
        general.sale = normalizePromotion(
            body.sale,
            "quantity"
        );
    }

    if (body.promotionMode !== undefined) {
        if (
            !["legacy", "category", "custom"]
                .includes(body.promotionMode)
        ) {
            fail("Modalidade promocional inválida");
        }

        settings.promotionMode =
            body.promotionMode;
    }

    if (body.customPromotion !== undefined) {
        settings.customPromotion = normalizePromotion(
            body.customPromotion,
            "minimumQuantity"
        );
    }

    const categoryRevision =
        body.categoryRevision === undefined

            ? undefined

            : numberValue(
                body.categoryRevision,
                "Versão da categoria",
                true
            );

    return {
        general,
        commercial,
        settings,

        requestedModes: normalizeModes(
            body.commercialModes
        ),

        categoryRevision
    };
}

// =====================================
// RESOLVER PROMOÇÃO DO PRODUTO
// =====================================

function resolvePromotion(record, settings, price) {
    const mode =
        settings.promotionMode ??
        (
            record
                ? record.promotionMode || "legacy"
                : "category"
        );

    if (mode !== "custom") {
        return {
            promotionMode: mode,
            customPromotion: undefined
        };
    }

    const promotion =
        settings.customPromotion ??
        record?.customPromotion ??
        {
            promotionalPrice: null,
            minimumQuantity: 0
        };

    if (
        promotion.promotionalPrice != null &&
        promotion.promotionalPrice > price &&
        (
            !record ||
            settings.customPromotion !== undefined
        )
    ) {
        fail(
            "O preço promocional não pode superar " +
            "o preço de venda"
        );
    }

    return {
        promotionMode: "custom",

        customPromotion: {
            promotionalPrice:
                promotion.promotionalPrice ?? null,

            minimumQuantity:
                promotion.minimumQuantity ?? 0
        }
    };
}

// =====================================
// PERMISSÃO DA UNIDADE
// =====================================

async function getAuthorizedStore(req, session) {
    const store = await Store.findOne({
        _id: req.store._id,
        active: true,
        owners: req.currentUser._id
    }).session(session);

    if (!store) {
        fail("Loja indisponível", 403);
    }

    return store;
}

function checkCategoryRevision(category, expected) {
    if (
        expected !== undefined &&
        category.commercialRevision - 1 !== expected
    ) {
        fail(
            "A configuração comercial da categoria mudou. " +
            "Feche e abra novamente o formulário.",
            409
        );
    }
}

// =====================================
// TRATAMENTO DE ERROS
// =====================================

function handleError(error, res, next) {
    if (error.statusCode) {
        return res.status(error.statusCode).send({
            message: error.message
        });
    }

    if (
        error.name === "ValidationError" ||
        error.name === "CastError"
    ) {
        return res.status(400).send({
            message: "Dados do produto inválidos"
        });
    }

    if (error.code === 11000) {
        return res.status(409).send({
            message:
                "Cadastro duplicado ou alteração simultânea. " +
                "Atualize a página."
        });
    }

    return next(error);
}

async function cleanupImage(image, error) {
    if (!image?.public_id) return;

    if (
        error?.hasErrorLabel?.(
            "UnknownTransactionCommitResult"
        )
    ) {
        return;
    }

    try {
        await cloudinary.uploader.destroy(
            image.public_id
        );
    } catch (cleanupError) {
        console.error(
            "Erro ao remover imagem:",
            cleanupError
        );
    }
}

// =====================================
// CONSULTAS LEGADAS
// =====================================

module.exports.getProducts = (req, res, next) => {
    Product.find({})
        .then(products => res.send(products))
        .catch(next);
};

module.exports.getProductById = async (req, res, next) => {
    try {
        const id = req.params.productId;

        if (!mongoose.isValidObjectId(id)) {
            fail("ID do produto inválido");
        }

        const product = await Product.findById(id);

        if (!product) {
            fail("Produto não encontrado", 404);
        }

        return res.send(product);

    } catch (error) {
        return handleError(error, res, next);
    }
};

// =====================================
// CARDÁPIO ADMINISTRATIVO
// =====================================

module.exports.getManagementProducts = async (
    req,
    res,
    next
) => {
    try {
        let query = StoreProduct.find({
            store: req.store._id
        }).populate("product");

        if (req.currentUser.role !== "owner") {
            query = query.select("-costPrice");
        }

        const records = await query.lean();

        const products = records
            .filter(record => record.product)
            .sort((a, b) =>
                a.product.name.localeCompare(
                    b.product.name,
                    "pt-BR"
                )
            );

        res.set("Cache-Control", "no-store");

        return res.send(products);

    } catch (error) {
        return next(error);
    }
};

// =====================================
// CADASTRAR PRODUTO
// =====================================

module.exports.createProduct = async (req, res, next) => {
    let session;
    let uploadedImage;
    let result;

    try {
        const {
            general,
            commercial,
            settings,
            requestedModes,
            categoryRevision
        } = normalizeProduct(req.body || {}, true);

        if (!req.file) {
            fail("Imagem do produto é obrigatória");
        }

        if (settings.promotionMode === "legacy") {
            fail("Novos produtos não utilizam a modalidade legada");
        }

        await ensureCategoryIndexes();

        uploadedImage = await uploadImage(
            req.file.buffer
        );

        session = await mongoose.startSession();

        await session.withTransaction(async () => {
            const store = await getAuthorizedStore(
                req,
                session
            );

            const category = await lockCategory({
                storeId: store._id,
                categoryName: general.category,
                session
            });

            checkCategoryRevision(
                category,
                categoryRevision
            );

            const effective = resolveCommercial({
                category,
                input: commercial,
                requestedModes
            });

            const promotion = resolvePromotion(
                null,
                settings,
                effective.price
            );

            if (
                general.sale?.promotionalPrice != null &&
                general.sale.promotionalPrice >
                    effective.price
            ) {
                fail("Preço promocional legado inválido");
            }

            const product = new Product({
                ...general,

                price: effective.price,

                available:
                    settings.available ?? true,

                image: {
                    url: uploadedImage.secure_url,
                    publicId: uploadedImage.public_id
                }
            });

            await product.save({ session });

            const storeProduct = new StoreProduct({
                store: store._id,

                product: product._id,

                ...effective,

                ...promotion,

                stock: settings.stock ?? 0,

                available:
                    settings.available ?? true,

                availableOnline:
                    settings.availableOnline ?? true
            });

            await storeProduct.save({ session });

            if (storeProduct.stock > 0) {
                await new StockMovement({
                    store: store._id,

                    storeProduct: storeProduct._id,

                    product: product._id,

                    type: "adjustment",

                    direction: "in",

                    quantity: storeProduct.stock,

                    stockBefore: 0,

                    stockAfter: storeProduct.stock,

                    reason: "Estoque inicial do cadastro",

                    employee: req.currentUser._id

                }).save({ session });
            }

            result = {
                product: product.toObject(),

                storeProduct: storeProduct.toObject()
            };
        });

        return res.status(201).send(result);

    } catch (error) {
        await cleanupImage(uploadedImage, error);

        return handleError(error, res, next);

    } finally {
        if (session) {
            await session.endSession();
        }
    }
};

// =====================================
// EDITAR PRODUTO
// =====================================

module.exports.updateProduct = async (req, res, next) => {
    let session;
    let uploadedImage;
    let result;

    try {
        const { productId } = req.params;

        if (!mongoose.isValidObjectId(productId)) {
            fail("ID do produto inválido");
        }

        const {
            general,
            commercial,
            settings,
            requestedModes,
            categoryRevision
        } = normalizeProduct(req.body || {});

        const linked = await StoreProduct.exists({
            store: req.store._id,
            product: productId
        });

        if (!linked) {
            fail("Produto não encontrado nesta loja", 404);
        }

        await ensureCategoryIndexes();

        if (req.file) {
            uploadedImage = await uploadImage(
                req.file.buffer
            );

            general.image = {
                url: uploadedImage.secure_url,
                publicId: uploadedImage.public_id
            };
        }

        session = await mongoose.startSession();

        await session.withTransaction(async () => {
            const store = await getAuthorizedStore(
                req,
                session
            );

            const product = await Product.findById(
                productId
            ).session(session);

            const record = await StoreProduct.findOne({
                store: store._id,
                product: productId
            }).session(session);

            if (!product || !record) {
                fail("Produto não encontrado", 404);
            }

            const previousCategory = product.category;

            const nextCategory =
                req.body?.category === previousCategory

                    ? previousCategory

                    : general.category ?? previousCategory;

            const linkedStores = await StoreProduct
                .distinct("store", {
                    product: product._id
                })
                .session(session);

            // Alterar categoria de um produto compartilhado
            // exige revisar seus vínculos em todas as lojas.

            if (
                previousCategory !== nextCategory &&
                linkedStores.length > 1
            ) {
                fail(
                    "Este produto pertence a múltiplas unidades. " +
                    "A transferência de categoria exige uma operação específica.",
                    409
                );
            }

            // Se houver mudança de categoria, proteger
            // tanto a categoria antiga quanto a nova.

            if (previousCategory !== nextCategory) {
                await lockCategory({
                    storeId: store._id,
                    categoryName: previousCategory,
                    session
                });
            }

            const category = await lockCategory({
                storeId: store._id,
                categoryName: nextCategory,
                session
            });

            checkCategoryRevision(
                category,
                categoryRevision
            );

            const effective = resolveCommercial({
                record,
                category,
                input: commercial,
                requestedModes
            });

            const promotion = resolvePromotion(
                record,
                settings,
                effective.price
            );

            product.set({
                ...general,
                category: nextCategory
            });

            if (product.isModified()) {
                const ownedCount =
                    await Store.countDocuments({
                        _id: { $in: linkedStores },
                        owners: req.currentUser._id
                    }).session(session);

                if (ownedCount !== linkedStores.length) {
                    fail(
                        "O cadastro geral é compartilhado " +
                        "com outras unidades.",
                        403
                    );
                }
            }

            if (
                general.sale?.promotionalPrice != null &&
                general.sale.promotionalPrice >
                    effective.price
            ) {
                fail("Preço promocional legado inválido");
            }

            record.set(effective);

            // Preservar a ausência do campo em documentos
            // antigos quando nenhuma modalidade foi alterada.

            if (
                record.promotionMode !== undefined ||
                settings.promotionMode !== undefined
            ) {
                record.promotionMode =
                    promotion.promotionMode;
            }

            record.customPromotion =
                promotion.customPromotion;

            for (const field of [
                "available",
                "availableOnline"
            ]) {
                if (settings[field] !== undefined) {
                    record[field] = settings[field];
                }
            }

            if (linkedStores.length === 1) {
                product.price = effective.price;

                if (settings.available !== undefined) {
                    product.available = settings.available;
                }
            }

            if (product.isModified()) {
                await product.save({ session });
            }

            if (record.isModified()) {
                await record.save({ session });
            }

            result = {
                product: product.toObject(),

                storeProduct: record.toObject()
            };
        });

        return res.send(result);

    } catch (error) {
        await cleanupImage(uploadedImage, error);

        return handleError(error, res, next);

    } finally {
        if (session) {
            await session.endSession();
        }
    }
};

// =====================================
// ATUALIZAR DISPONIBILIDADE
// =====================================

module.exports.updateAvailability = async (
    req,
    res,
    next
) => {
    try {
        const { productId } = req.params;

        if (!mongoose.isValidObjectId(productId)) {
            fail("ID do produto inválido");
        }

        const update = {};

        for (const field of [
            "available",
            "availableOnline"
        ]) {
            if (req.body?.[field] !== undefined) {
                update[field] = booleanValue(
                    req.body[field],
                    field
                );
            }
        }

        if (Object.keys(update).length === 0) {
            fail("Informe a disponibilidade");
        }

        const record = await StoreProduct.findOneAndUpdate(
            {
                store: req.store._id,
                product: productId
            },
            { $set: update },
            {
                new: true,
                runValidators: true
            }
        ).populate("product");

        if (!record) {
            fail("Produto não encontrado nesta loja", 404);
        }

        return res.send(record);

    } catch (error) {
        return handleError(error, res, next);
    }
};

// =====================================
// EXCLUSÃO DEFINITIVA BLOQUEADA
// =====================================

module.exports.deleteProduct = (req, res) => {
    return res.status(409).send({
        code: "PRODUCT_DELETION_DISABLED",

        message:
            "A exclusão definitiva está indisponível. " +
            "Desative o produto para preservar seu histórico."
    });
};

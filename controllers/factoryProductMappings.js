const Mapping = require(
    "../models/factoryProductMappings"
);

const Supplier = require("../models/suppliers");

const FactoryTemplate = require(
    "../models/factoryTemplates"
);

const StoreProduct = require(
    "../models/storeProducts"
);

require("../models/products");

// =====================================
// VALIDACAO
// =====================================

function fail(message, statusCode = 400) {
    throw Object.assign(
        new Error(message),
        { statusCode }
    );
}

function validId(value) {
    return (
        typeof value === "string" &&
        /^[a-f0-9]{24}$/i.test(value)
    );
}

function handleError(error, res, next) {
    if (error.code === 11000) {
        return res.status(409).send({
            message:
                "A vinculação foi modificada. Atualize a lista."
        });
    }

    if (
        [400, 403, 404, 409].includes(
            error.statusCode
        )
    ) {
        return res.status(error.statusCode).send({
            message: error.message
        });
    }

    return next(error);
}

function scope(req) {
    if (
        !(

            req.currentUser?.role === "owner" ||

            (

                req.currentUser?.role === "employee" &&

                req.factoryPurchaseOperational === true
            )
        ) ||
        !req.store?._id ||
        !req.supplier?._id ||
        req.supplier.type !== "factory" ||
        String(req.supplier.store) !==
            String(req.store._id)
    ) {
        fail("Operação não autorizada.", 403);
    }

    return {
        store: req.store._id,
        supplier: req.supplier._id
    };
}

// =====================================
// MODELO VIGENTE
// =====================================

async function getActiveTemplate(req) {
    const filter = scope(req);

    const templateId =
        req.supplier.factoryTemplateState
            ?.activeTemplateId;

    if (!templateId) {
        fail(
            "Ative um modelo da fábrica antes de vincular os produtos.",
            409
        );
    }

    const template =
        await FactoryTemplate.findOne({
            ...filter,
            _id: templateId
        })
            .select(
                "_id store supplier version metadata"
            )
            .lean();

    if (
        !template ||
        !Array.isArray(template.metadata?.products)
    ) {
        fail(
            "Modelo vigente inconsistente.",
            409
        );
    }

    return template;
}

// =====================================
// NORMALIZAR NOMES
// =====================================

function normalize(value) {
    return String(value || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function cleanDescription(value) {
    return normalize(
        String(value || "")
            .replace(/^\s*\(ESGOTADO\)\s*/i, "")
    );
}

const ignoredWords = new Set([
    "de", "da", "do", "das", "dos",
    "com", "e", "a", "o"
]);

function words(value) {
    return new Set(
        normalize(value)
            .split(" ")
            .filter(word =>
                word && !ignoredWords.has(word)
            )
    );
}

// Pontuação textual, não probabilidade
// de correspondência correta.

function similarity(factoryName, internalName) {

    const a = words(factoryName);
    const b = words(internalName);

    if (!a.size || !b.size) return 0;

    const shared = [...a].filter(
        word => b.has(word)
    ).length;

    return Math.round(
        200 * shared / (a.size + b.size)
    );
}

function getSuggestions(factoryProduct, catalog) {

    const name = cleanDescription(
        factoryProduct.description
    );

    return catalog
        .map(item => {

            const score = Math.max(
                similarity(name, item.name),

                similarity(
                    name,
                    item.category + " " + item.name
                )
            );

            return {
                ...item,
                score
            };
        })

        .filter(item => item.score >= 55)

        .sort((a, b) =>
            b.score - a.score ||
            a.name.localeCompare(b.name, "pt-BR") ||
            a.storeProductId.localeCompare(
                b.storeProductId
            )
        )

        .slice(0, 3);
}

// =====================================
// SERIALIZAR CATALOGO E VINCULACOES
// =====================================

function serializeCatalogItem(item) {
    if (!item.product?._id) return null;

    return {
        storeProductId: String(item._id),
        productId: String(item.product._id),

        name: item.product.name,
        category: item.product.category,

        available: item.available !== false
    };
}

function serializeMapping(mapping) {
    if (!mapping) return null;

    return {
        _id: String(mapping._id),

        factoryCode: mapping.factoryCode,

        productId: String(mapping.product),

        storeProductId:
            String(mapping.storeProduct),

        stockUnitsPerCrate:
            mapping.stockUnitsPerCrate,

        confirmedTemplateId:
            String(mapping.confirmedTemplate),

        confirmedDescription:
            mapping.confirmedDescription,

        confirmedUnitsPerCrate:
            mapping.confirmedUnitsPerCrate,

        confirmedAt: mapping.confirmedAt,

        active: mapping.active,

        revision: mapping.revision
    };
}

function classify(factoryProduct, mapping, target) {

    if (!mapping || !mapping.active) {
        return {
            status: "unlinked",
            issues: []
        };
    }

    const issues = [];

    if (!target) {
        issues.push("internal_product_missing");

    } else if (
        String(mapping.product) !==
        target.productId
    ) {
        issues.push("internal_product_changed");
    }

    if (
        cleanDescription(
            mapping.confirmedDescription
        ) !==
        cleanDescription(
            factoryProduct.description
        )
    ) {
        issues.push("description_changed");
    }

    if (
        mapping.confirmedUnitsPerCrate !==
        factoryProduct.unitsPerCrate
    ) {
        issues.push("packaging_changed");
    }

    return {
        status: issues.length
            ? "review"
            : "linked",

        issues
    };
}

// =====================================
// LISTAR PRODUTOS E SUGESTOES
// =====================================

module.exports.getMappings =
    async (req, res, next) => {
        try {
            res.set("Cache-Control", "no-store");

            const filter = scope(req);

            const template =
                await getActiveTemplate(req);

            const products =
                template.metadata.products;

            const [records, mappings] =
                await Promise.all([

                    StoreProduct.find({
                        store: req.store._id
                    })
                        .select("_id product available")
                        .populate(
                            "product",
                            "name category"
                        )
                        .limit(5001)
                        .lean(),

                    Mapping.find(filter).lean()
                ]);

            if (records.length > 5000) {
                fail(
                    "Catálogo superior ao limite desta consulta.",
                    409
                );
            }

            const catalog = records
                .map(serializeCatalogItem)
                .filter(Boolean)
                .sort((a, b) =>
                    a.name.localeCompare(
                        b.name,
                        "pt-BR"
                    )
                );

            const catalogById = new Map(
                catalog.map(item => [
                    item.storeProductId,
                    item
                ])
            );

            const mappingsByCode = new Map(
                mappings.map(item => [
                    item.factoryCode,
                    item
                ])
            );

            const currentCodes = new Set(
                products.map(p => p.factoryCode)
            );

            const summary = {
                totalProducts: products.length,
                linkedProducts: 0,
                unlinkedProducts: 0,
                reviewProducts: 0,
                suggestedProducts: 0,
                removedMappings: 0
            };

            const items = products.map(product => {

                const mapping =
                    mappingsByCode.get(
                        product.factoryCode
                    );

                const target = mapping
                    ? catalogById.get(
                        String(mapping.storeProduct)
                    ) || null
                    : null;

                const classification =
                    classify(
                        product,
                        mapping,
                        target
                    );

                const suggestions =
                    classification.status !== "linked"
                        ? getSuggestions(product, catalog)
                        : [];

                if (
                    classification.status === "linked"
                ) {
                    summary.linkedProducts++;

                } else if (
                    classification.status === "review"
                ) {
                    summary.reviewProducts++;

                } else {
                    summary.unlinkedProducts++;
                }

                if (suggestions.length) {
                    summary.suggestedProducts++;
                }

                return {
                    factoryProduct: {
                        factoryCode:
                            product.factoryCode,

                        description:
                            product.description,

                        unitsPerCrate:
                            product.unitsPerCrate,

                        grossCratePriceInCents:
                            product.grossCratePriceInCents,

                        discountRate:
                            product.discountRate,

                        available:
                            product.available
                    },

                    ...classification,

                    mapping:
                        serializeMapping(mapping),

                    internalProduct: target,

                    suggestions
                };
            });

            const removedMappings = mappings
                .filter(mapping =>
                    mapping.active &&
                    !currentCodes.has(
                        mapping.factoryCode
                    )
                )
                .map(serializeMapping);

            summary.removedMappings =
                removedMappings.length;

            return res.send({
                storeId: String(req.store._id),

                supplierId:
                    String(req.supplier._id),

                template: {
                    _id: String(template._id),
                    version: template.version
                },

                summary,

                items,

                catalog,

                removedMappings
            });

        } catch (error) {
            return handleError(
                error, res, next
            );
        }
    };

// =====================================
// PROTEGER ALTERACOES SIMULTANEAS
// =====================================

let indexesPromise;

function ensureIndexes() {
    if (!indexesPromise) {
        indexesPromise = Mapping.createIndexes()
            .catch(error => {
                indexesPromise = null;
                throw error;
            });
    }

    return indexesPromise;
}

// =====================================
// SALVAR OU DESATIVAR VINCULACAO
// =====================================

module.exports.saveMapping =
    async (req, res, next) => {
        try {
            res.set("Cache-Control", "no-store");

            const filter = scope(req);

            if (!req.supplier.active) {
                fail("Fornecedor inativo.", 409);
            }

            const {
                factoryCode
            } = req.params;

            const body = req.body;

            if (
                !/^\d{1,20}$/.test(factoryCode) ||
                !body ||
                typeof body !== "object" ||
                Array.isArray(body)
            ) {
                fail("Vinculação inválida.");
            }

            const {
                action,
                templateId,
                expectedRevision
            } = body;

            if (
                !["link", "unlink"].includes(action) ||
                !validId(templateId) ||
                !(
                    expectedRevision === null ||
                    (
                        Number.isSafeInteger(
                            expectedRevision
                        ) &&
                        expectedRevision >= 1
                    )
                )
            ) {
                fail("Dados de confirmação inválidos.");
            }

            const allowedFields = [
                "action",
                "templateId",
                "expectedRevision",
                "storeProductId",
                "stockUnitsPerCrate"
            ];

            if (
                Object.keys(body).some(key =>
                    !allowedFields.includes(key)
                )
            ) {
                fail("Existem campos não permitidos.");
            }

            const template =
                await getActiveTemplate(req);

            if (
                String(template._id) !== templateId
            ) {
                fail(
                    "O modelo vigente mudou. Atualize a lista.",
                    409
                );
            }

            const factoryProduct =
                template.metadata.products.find(
                    product =>
                        product.factoryCode === factoryCode
                );

            if (!factoryProduct) {
                fail(
                    "Código não encontrado no modelo vigente.",
                    404
                );
            }

            const mappingFilter = {
                ...filter,
                factoryCode
            };

            await ensureIndexes();



            const {
                syncFactoryLinkedCosts
            } = require("../utils/factoryOrderCalculator");

            const costSession =
                await require("mongoose").startSession();

            let result;

            try {

                result = await costSession.withTransaction(
                    async () => {

                    const session = costSession;

                    function finish(status, body) {

                        return { status, body };
                    }

                    // Serializar alterações de vinculação
                    // e ativação do modelo.

                    const locked = await Supplier.updateOne({

                        _id: req.supplier._id,

                        store: req.store._id,

                        type: "factory",

                        active: true,

                        "factoryTemplateState.activeTemplateId":
                            template._id

                    }, {

                        $inc: {
                            factoryCostSyncRevision: 1
                        }

                    }, { session });

                    if (locked.matchedCount !== 1) {

                        fail(
                            "O modelo vigente mudou. Atualize a lista.",
                            409
                        );
                    }

const existing =
                await Mapping.findOne(
                    mappingFilter
                ).session(session).lean();

            if (
                (existing?.revision ?? null) !==
                expectedRevision
            ) {
                fail(
                    "A vinculação mudou. Atualize a lista.",
                    409
                );
            }

            if (action === "unlink") {

                if (!existing?.active) {
                    fail(
                        "Não existe uma vinculação ativa.",
                        409
                    );
                }

                const updated =
                    await Mapping.findOneAndUpdate(
                        {
                            ...mappingFilter,

                            revision:
                                expectedRevision
                        },

                        {
                            $set: {
                                active: false,

                                updatedBy:
                                    req.currentUser._id
                            },

                            $inc: {
                                revision: 1
                            }
                        },

                        {
                            returnDocument: "after",
                            runValidators: true
                        }
                    ).session(session).lean();

                if (!updated) {
                    fail(
                        "Vinculação modificada simultaneamente.",
                        409
                    );
                }

                return finish(200,{
                    message:
                        "Vinculação desativada.",

                    mapping:
                        serializeMapping(updated)
                });
            }

            const {
                storeProductId,
                stockUnitsPerCrate
            } = body;

            if (
                !validId(storeProductId) ||
                !Number.isSafeInteger(
                    stockUnitsPerCrate
                ) ||
                stockUnitsPerCrate < 1 ||
                stockUnitsPerCrate > 100000
            ) {
                fail(
                    "Produto ou conversão de unidades inválida."
                );
            }

            const target =
                await StoreProduct.findOne({
                    _id: storeProductId,

                    store: req.store._id
                })
                    .populate(
                        "product",
                        "name category"
                    )
                    .session(session).lean();

            if (!target?.product?._id) {
                fail(
                    "Produto não encontrado nesta unidade.",
                    404
                );
            }

            // Verificar novamente o modelo
            // antes da confirmação.

            const currentSupplier =
                await Supplier.exists({
                    _id: req.supplier._id,

                    store: req.store._id,

                    type: "factory",

                    active: true,

                    "factoryTemplateState.activeTemplateId":
                        template._id
                }).session(session);

            if (!currentSupplier) {
                fail(
                    "O fornecedor ou o modelo vigente mudou.",
                    409
                );
            }

            const data = {
                product: target.product._id,

                storeProduct: target._id,

                stockUnitsPerCrate,

                confirmedTemplate: template._id,

                confirmedDescription:
                    factoryProduct.description,

                confirmedUnitsPerCrate:
                    factoryProduct.unitsPerCrate,

                confirmedBy:
                    req.currentUser._id,

                confirmedAt: new Date(),

                updatedBy:
                    req.currentUser._id,

                active: true
            };

            let saved;

            if (existing) {

                saved =
                    await Mapping.findOneAndUpdate(
                        {
                            ...mappingFilter,

                            revision:
                                expectedRevision
                        },

                        {
                            $set: data,

                            $inc: {
                                revision: 1
                            }
                        },

                        {
                            returnDocument: "after",
                            runValidators: true
                        }
                    ).session(session).lean();

                if (!saved) {
                    fail(
                        "Vinculação modificada simultaneamente.",
                        409
                    );
                }

            } else {

                saved = (await Mapping.create([{
                    ...mappingFilter,

                    ...data,

                    revision: 1,

                    createdBy:
                        req.currentUser._id
                }], { session }))[0];
            }



            const costSync = await syncFactoryLinkedCosts({

                storeId: req.store._id,

                supplierId: req.supplier._id,

                templateId: template._id,

                targetId: target._id,

                session
            });

            if (

                costSync.updated !== 1 ||

                costSync.skipped !== 0

            ) {

                fail(

                    "Não foi possível atualizar o custo da vinculação: " +

                    (costSync.items[0]?.issue || "INVALID_COST"),

                    409
                );
            }

            return finish(existing ? 200 : 201,{
                message:
                    "Vinculação confirmada.",

                mapping:
                    serializeMapping(saved),

                internalProduct:
                    serializeCatalogItem(target),
                costSync
            });

                }, {

                    readPreference: "primary",

                    readConcern: {
                        level: "snapshot"
                    },

                    writeConcern: {
                        w: "majority"
                    }
                });

            } finally {

                await costSession.endSession();
            }

            return res.status(result.status)
                .send(result.body);

        } catch (error) {
            return handleError(
                error, res, next
            );
        }
    };

const { createHash } = require("node:crypto");

const FactoryOrder = require(
    "../models/factoryOrders"
);

const FactoryTemplate = require(
    "../models/factoryTemplates"
);

const Mapping = require(
    "../models/factoryProductMappings"
);

const Supplier = require(
    "../models/suppliers"
);

const StoreProduct = require(
    "../models/storeProducts"
);

require("../models/products");

const {
    calculateFactoryOrder,
    MAX_ITEMS,
    MAX_CRATES
} = require("../utils/factoryOrderCalculator");

// =====================================
// VALIDACAO E SEGURANCA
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

function scope(req) {

    if (
        !(

            req.currentUser?.role === "owner" ||

            (

                req.currentUser?.role === "employee" &&

                req.factoryPurchaseOperational === true
            )
        ) ||
        !req.currentUser?._id ||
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

function handleError(error, res, next) {

    if (
        [400, 403, 404, 409, 413].includes(
            error.statusCode
        )
    ) {
        return res.status(error.statusCode).send({
            message: error.message
        });
    }

    if (error.name === "ValidationError") {
        return res.status(400).send({
            message: "Dados do pedido inválidos."
        });
    }

    if (error.code === 11000) {
        return res.status(409).send({
            message:
                "Conflito de gravação. Atualize os pedidos."
        });
    }

    return next(error);
}

function noCache(res) {
    res.set("Cache-Control", "no-store");
}

function validateBody(body, allowedFields) {

    if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body)
    ) {
        fail("Dados do pedido inválidos.");
    }

    if (
        Object.keys(body).some(key =>
            !allowedFields.includes(key)
        )
    ) {
        fail("Existem campos não permitidos.");
    }
}

function validRevision(value) {

    if (
        !Number.isSafeInteger(value) ||
        value < 1
    ) {
        fail("Revisão do pedido inválida.");
    }

    return value;
}

// =====================================
// NORMALIZAR PEDIDO
// =====================================

function normalizeInput(body, extraFields = []) {

    validateBody(body, [
        "templateId",
        "items",
        "notes",
        ...extraFields
    ]);

    if (!validId(body.templateId)) {
        fail("Modelo da fábrica inválido.");
    }

    if (
        !Array.isArray(body.items) ||
        body.items.length < 1 ||
        body.items.length > MAX_ITEMS
    ) {
        fail("Informe os produtos do pedido.");
    }

    const seen = new Set();

    const items = body.items.map(item => {

        validateBody(item, [
            "factoryCode",
            "crates"
        ]);

        if (
            typeof item.factoryCode !== "string" ||
            !/^\d{1,20}$/.test(item.factoryCode) ||
            seen.has(item.factoryCode) ||
            !Number.isSafeInteger(item.crates) ||
            item.crates < 1 ||
            item.crates > MAX_CRATES
        ) {
            fail(
                "Código ou quantidade de engradados inválida."
            );
        }

        seen.add(item.factoryCode);

        return {
            factoryCode: item.factoryCode,
            crates: item.crates
        };
    });

    items.sort((a, b) =>
        a.factoryCode.localeCompare(b.factoryCode)
    );

    const notes =
        body.notes === undefined
            ? ""
            : body.notes;

    if (
        typeof notes !== "string" ||
        notes.length > 2000
    ) {
        fail("Observações inválidas.");
    }

    return {
        templateId: body.templateId.toLowerCase(),
        items,
        notes: notes.trim()
    };
}

function creationHash(input) {

    return createHash("sha256")
        .update(JSON.stringify(input))
        .digest("hex");
}

function normalizeDescription(value) {

    return String(value || "")
        .replace(/^\s*\(ESGOTADO\)\s*/i, "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

// =====================================
// MODELO VIGENTE
// =====================================

async function getActiveTemplate(req, templateId) {

    const filter = scope(req);

    const supplier =
        await Supplier.findOne({
            _id: req.supplier._id,
            store: req.store._id,
            type: "factory"
        }).lean();

    if (!supplier?.active) {
        fail("Fornecedor inativo.", 409);
    }

    const activeId =
        supplier.factoryTemplateState
            ?.activeTemplateId;

    if (!activeId) {
        fail(
            "Ative um modelo da fábrica antes de criar pedidos.",
            409
        );
    }

    if (String(activeId) !== templateId) {
        fail(
            "O modelo vigente mudou. Atualize os produtos.",
            409
        );
    }

    const template =
        await FactoryTemplate.findOne({
            ...filter,
            _id: activeId
        })
            .select(
                "_id store supplier version sha256 metadata"
            )
            .lean();

    if (
        !template ||
        !Array.isArray(template.metadata?.products) ||
        template.metadata.summary
            ?.unclassifiedDiscountProducts !== 0
    ) {
        fail(
            "Modelo vigente inconsistente.",
            409
        );
    }

    return template;
}

async function assertActiveTemplate(req, templateId) {

    const exists = await Supplier.exists({
        _id: req.supplier._id,

        store: req.store._id,

        type: "factory",

        active: true,

        "factoryTemplateState.activeTemplateId":
            templateId
    });

    if (!exists) {
        fail(
            "O modelo ou fornecedor mudou. Atualize o pedido.",
            409
        );
    }
}

// =====================================
// SNAPSHOT DAS VINCULACOES
// =====================================

async function attachMappings(
    req,
    calculated,
    template
) {

    const filter = scope(req);

    const codes = calculated.items.map(
        item => item.factoryCode
    );

    const mappings =
        await Mapping.find({
            ...filter,

            factoryCode: {
                $in: codes
            },

            active: true
        }).lean();

    const targetIds = [
        ...new Set(
            mappings.map(mapping =>
                String(mapping.storeProduct)
            )
        )
    ];

    const storeProducts = targetIds.length
        ? await StoreProduct.find({
            store: req.store._id,

            _id: {
                $in: targetIds
            }
        })
            .select("_id product")
            .populate("product", "_id")
            .lean()
        : [];

    const mappingsByCode = new Map(
        mappings.map(mapping => [
            mapping.factoryCode,
            mapping
        ])
    );

    const targetsById = new Map(
        storeProducts.map(product => [
            String(product._id),
            product
        ])
    );

    const templateProducts = new Map(
        template.metadata.products.map(product => [
            product.factoryCode,
            product
        ])
    );

    for (const item of calculated.items) {

        const mapping =
            mappingsByCode.get(item.factoryCode);

        item.mappingSnapshot = null;
        item.mappingStatus = "unlinked";

        if (!mapping) continue;

        const target =
            targetsById.get(
                String(mapping.storeProduct)
            );

        const source =
            templateProducts.get(item.factoryCode);

        const valid =
            target?.product?._id &&

            String(target.product._id) ===
                String(mapping.product) &&

            normalizeDescription(
                mapping.confirmedDescription
            ) ===
            normalizeDescription(
                source.description
            ) &&

            mapping.confirmedUnitsPerCrate ===
                source.unitsPerCrate &&

            Number.isSafeInteger(mapping.revision) &&
            mapping.revision >= 1 &&

            Number.isSafeInteger(
                mapping.stockUnitsPerCrate
            ) &&

            mapping.stockUnitsPerCrate >= 1 &&
            mapping.stockUnitsPerCrate <= 100000;

        if (!valid) {
            item.mappingStatus = "review";
            continue;
        }

        const stockUnits =
            item.crates *
            mapping.stockUnitsPerCrate;

        if (!Number.isSafeInteger(stockUnits)) {
            fail(
                "Conversão de estoque excede o limite permitido."
            );
        }

        item.mappingStatus = "linked";

        item.mappingSnapshot = {
            mapping: mapping._id,

            revision: mapping.revision,

            product: mapping.product,

            storeProduct: mapping.storeProduct,

            stockUnitsPerCrate:
                mapping.stockUnitsPerCrate
        };
    }

    return calculated;
}

// =====================================
// PREPARAR PEDIDO
// =====================================

async function prepareOrder(req, input) {

    const template =
        await getActiveTemplate(
            req,
            input.templateId
        );

    const calculated =
        calculateFactoryOrder(
            template.metadata,
            input.items
        );

    await attachMappings(
        req,
        calculated,
        template
    );

    return {
        template,
        calculated
    };
}

function mappingSummary(items) {

    return {
        linkedProducts:
            items.filter(item =>
                item.mappingStatus === "linked"
            ).length,

        unlinkedProducts:
            items.filter(item =>
                item.mappingStatus === "unlinked"
            ).length,

        reviewProducts:
            items.filter(item =>
                item.mappingStatus === "review"
            ).length
    };
}

// =====================================
// SERIALIZACAO
// =====================================

function serialize(record, detail = false) {

    const result = {
        _id: String(record._id),

        storeId: String(record.store),

        supplierId: String(record.supplier),

        templateId: String(record.template),

        templateVersion: record.templateVersion,

        status: record.status,

        dispatch: serializeFactoryDispatchSummary(record.emailDispatch),
        displayStatus: factoryOrderDisplayStatus(record),

        revision: record.revision,

        totals: record.totals,

        notes: record.notes || "",

        createdBy: String(record.createdBy),

        updatedBy: String(record.updatedBy),

        createdAt: record.createdAt,

        updatedAt: record.updatedAt,

        cancelledAt:
            record.cancelledAt || null
    };

    if (detail) {

        result.items = record.items;

        result.discountGroups =
            record.discountGroups;

        result.templateSha256 =
            record.templateSha256;

        result.mappingSummary =
            mappingSummary(record.items);
    }

    return result;
}

// =====================================
// GARANTIR INDICES DE DUPLICIDADE
// =====================================

let indexesPromise;

function ensureIndexes() {

    if (!indexesPromise) {

        indexesPromise =
            FactoryOrder.createIndexes()
                .catch(error => {
                    indexesPromise = null;
                    throw error;
                });
    }

    return indexesPromise;
}

// =====================================
// CALCULAR SEM SALVAR
// =====================================

module.exports.previewFactoryOrder =
    async (req, res, next) => {
        try {

            noCache(res);

            scope(req);

            const input =
                normalizeInput(req.body);

            const {
                template,
                calculated
            } = await prepareOrder(req, input);

            return res.send({

                template: {
                    _id: String(template._id),
                    version: template.version
                },

                ...calculated,

                mappingSummary:
                    mappingSummary(calculated.items),

                notes: input.notes
            });

        } catch (error) {
            return handleError(error, res, next);
        }
    };

// =====================================
// PROTEGER CRIACAO DUPLICADA
// =====================================

function duplicateResponse(
    res,
    existing,
    hash
) {

    if (existing.creationHash !== hash) {
        fail(
            "Identificador de criação utilizado em outro pedido.",
            409
        );
    }

    return res.status(200).send({
        message: "Pedido já registrado.",
        duplicate: true,
        order: serialize(existing, true)
    });
}

// =====================================
// CRIAR RASCUNHO
// =====================================

module.exports.createFactoryOrder =
    async (req, res, next) => {
        try {

            noCache(res);

            const filter = scope(req);

            const input = normalizeInput(
                req.body,
                ["clientRequestId"]
            );

            const requestId =
                req.body.clientRequestId;

            if (
                typeof requestId !== "string" ||
                !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
                    .test(requestId)
            ) {
                fail(
                    "Identificador de criação inválido."
                );
            }

            const clientRequestId =
                requestId.toLowerCase();

            const hash =
                creationHash(input);

            const duplicateFilter = {
                ...filter,
                clientRequestId
            };

            await ensureIndexes();

            const existing =
                await FactoryOrder.findOne(
                    duplicateFilter
                ).lean();

            if (existing) {
                return duplicateResponse(
                    res,
                    existing,
                    hash
                );
            }

            const {
                template,
                calculated
            } = await prepareOrder(req, input);

            await assertActiveTemplate(
                req,
                template._id
            );

            let order;

            try {

                order = await FactoryOrder.create({
                    ...filter,

                    template: template._id,

                    templateVersion:
                        template.version,

                    templateSha256:
                        template.sha256,

                    clientRequestId,

                    creationHash: hash,

                    status: "draft",

                    revision: 1,

                    ...calculated,

                    notes: input.notes,

                    createdBy:
                        req.currentUser._id,

                    updatedBy:
                        req.currentUser._id
                });

            } catch (error) {

                if (error.code !== 11000) {
                    throw error;
                }

                const duplicate =
                    await FactoryOrder.findOne(
                        duplicateFilter
                    ).lean();

                if (!duplicate) throw error;

                return duplicateResponse(
                    res,
                    duplicate,
                    hash
                );
            }

            return res.status(201).send({
                message:
                    "Pedido salvo como rascunho.",

                duplicate: false,

                order: serialize(order, true)
            });

        } catch (error) {
            return handleError(error, res, next);
        }
    };

// =====================================
// LISTAR PEDIDOS
// =====================================

module.exports.getFactoryOrders =
    async (req, res, next) => {
        try {

            noCache(res);

            const filter = scope(req);

            const {
                status = "all",
                page = "1",
                limit = "25"
            } = req.query;

            if (
                !["all", "draft", "cancelled"]
                    .includes(status) ||

                typeof page !== "string" ||
                !/^\d+$/.test(page) ||

                typeof limit !== "string" ||
                !/^\d+$/.test(limit) ||

                Number(page) < 1 ||
                Number(page) > 10000 ||

                Number(limit) < 1 ||
                Number(limit) > 100
            ) {
                fail("Filtros inválidos.");
            }

            if (status !== "all") {
                filter.status = status;
            }

            const currentPage = Number(page);

            const pageLimit = Number(limit);

            const records =
                await FactoryOrder.find(filter)
                    .sort({
                        createdAt: -1,
                        _id: -1
                    })
                    .skip(
                        (currentPage - 1) *
                        pageLimit
                    )
                    .limit(pageLimit + 1)

            .select({

                _id: 1,

                store: 1,

                supplier: 1,

                template: 1,

                templateVersion: 1,

                status: 1,

                revision: 1,

                totals: 1,

                notes: 1,

                createdBy: 1,

                updatedBy: 1,

                createdAt: 1,

                updatedAt: 1,

                cancelledAt: 1,

                cancelledBy: 1,

                emailDispatch: 1,

                items: 1,

                factoryReceiving: 1

            })
            .lean()
;

            return res.send({

                storeId:
                    String(req.store._id),

                supplierId:
                    String(req.supplier._id),

                page: currentPage,

                limit: pageLimit,

                hasMore:
                    records.length > pageLimit,

                items: records
                    .slice(0, pageLimit)
                    .map(order =>
                        serialize(order)
                    )
            });

        } catch (error) {
            return handleError(error, res, next);
        }
    };

// =====================================
// CONSULTAR PEDIDO
// =====================================

async function findOrder(req) {

    const filter = scope(req);

    const { orderId } = req.params;

    if (!validId(orderId)) {
        fail("Pedido inválido.");
    }

    const order =
        await FactoryOrder.findOne({
            ...filter,
            _id: orderId
        }).select("+factoryReceiving");

    if (!order) {
        fail("Pedido não encontrado.", 404);
    }

    return order;
}

module.exports.getFactoryOrder =
    async (req, res, next) => {
        try {

            noCache(res);

            const order = await findOrder(req);

            return res.send(
                serialize(order, true)
            );

        } catch (error) {
            return handleError(error, res, next);
        }
    };

// =====================================
// EDITAR RASCUNHO
// =====================================

module.exports.updateFactoryOrder =
    async (req, res, next) => {
        try {

            noCache(res);

            const filter = scope(req);

            const input = normalizeInput(
                req.body,
                ["expectedRevision"]
            );

            const revision =
                validRevision(
                    req.body.expectedRevision
                );

            const order = await findOrder(req);

            if (order.status !== "draft") {
                fail(
                    "Somente rascunhos podem ser editados.",
                    409
                );
            }

            if (order.revision !== revision) {
                fail(
                    "O pedido foi atualizado em outro computador.",
                    409
                );
            }

            if (
                String(order.template) !==
                input.templateId
            ) {
                fail(
                    "Não é permitido trocar o modelo de um pedido.",
                    409
                );
            }

            const {
                template,
                calculated
            } = await prepareOrder(req, input);

            // Conferir a integridade do modelo
            // usado quando o pedido foi criado.

            if (
                order.templateSha256 !==
                template.sha256
            ) {
                fail(
                    "Integridade do modelo inconsistente.",
                    409
                );
            }

            const changes = {
                ...calculated,

                notes: input.notes,

                updatedBy:
                    req.currentUser._id
            };

            // Executar a validação completa do model.
            // findOneAndUpdate não executa os mesmos
            // hooks de validação de um documento.

            order.set({
                ...changes,
                revision: revision + 1
            });

            await order.validate();

            await assertActiveTemplate(
                req,
                template._id
            );

            const updated =
                await FactoryOrder.findOneAndUpdate(
                    {

                emailDispatch: {
                    $exists: false
                },

                        ...filter,

                        _id: order._id,

                        status: "draft",

                        revision
                    },

                    {
                        $set: changes,

                        $inc: {
                            revision: 1
                        }
                    },

                    {
                        returnDocument: "after",
                        runValidators: true
                    }
                ).lean();

            if (!updated) {
                fail(
                    "Pedido modificado simultaneamente. Atualize a página.",
                    409
                );
            }

            return res.send({
                message:
                    "Rascunho atualizado.",

                order: serialize(updated, true)
            });

        } catch (error) {
            return handleError(error, res, next);
        }
    };

// =====================================
// CANCELAR RASCUNHO
// =====================================

module.exports.cancelFactoryOrder =
    async (req, res, next) => {
        try {

            noCache(res);

            const filter = scope(req);

            validateBody(req.body, [
                "expectedRevision"
            ]);

            const revision =
                validRevision(
                    req.body.expectedRevision
                );

            const order = await findOrder(req);

            if (order.status === "cancelled") {
                return res.send({
                    message: "Pedido já cancelado.",

                    order: serialize(order, true)
                });
            }

            if (
                order.status !== "draft" ||
                order.revision !== revision
            ) {
                fail(
                    "Pedido não está disponível para cancelamento.",
                    409
                );
            }

            const updated =
                await FactoryOrder.findOneAndUpdate(
                    {

                emailDispatch: {
                    $exists: false
                },

                        ...filter,

                        _id: order._id,

                        status: "draft",

                        revision
                    },

                    {
                        $set: {
                            status: "cancelled",

                            cancelledAt: new Date(),

                            cancelledBy:
                                req.currentUser._id,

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
                ).lean();

            if (!updated) {
                fail(
                    "Pedido modificado simultaneamente.",
                    409
                );
            }

            return res.send({
                message:
                    "Pedido cancelado.",

                order: serialize(updated, true)
            });

        } catch (error) {
            return handleError(error, res, next);
        }
    };



// =====================================
// DOWNLOAD DO PEDIDO DA FABRICA
// =====================================

module.exports.downloadFactoryOrderWorkbook =
    async function downloadFactoryOrderWorkbook(
        req,
        res,
        next
    ) {

        const FactoryOrder =
            require("../models/factoryOrders");

        const FactoryTemplate =
            require("../models/factoryTemplates");

        const Supplier =
            require("../models/suppliers");

        const {
            generateFactoryOrderWorkbook
        } = require(
            "../utils/factoryOrderWorkbook"
        );

        function respond(status, message) {

            return res.status(status).json({
                message
            });
        }

        try {

            res.set(
                "Cache-Control",
                "private, no-store, max-age=0"
            );

            // =====================================
            // VALIDAR PERMISSAO E ESCOPO
            // =====================================

            if (
                !(

            req.currentUser?.role === "owner" ||

            (

                req.currentUser?.role === "employee" &&

                req.factoryPurchaseOperational === true
            )
        )
            ) {

                return respond(

                    403,

                    "Somente o proprietário pode exportar pedidos."
                );
            }

            const storeId = req.store?._id;

            const supplierId = req.supplier?._id;

            const orderId = req.params.orderId;

            if (
                !storeId ||

                !supplierId ||

                req.supplier?.type !== "factory" ||

                String(req.supplier.store) !==
                    String(storeId)
            ) {

                return respond(
                    403,
                    "Fornecedor ou unidade inválida."
                );
            }

            if (
                !/^[a-f0-9]{24}$/i.test(
                    String(orderId || "")
                )
            ) {

                return respond(
                    400,
                    "Identificador de pedido inválido."
                );
            }

            // =====================================
            // VALIDAR REVISAO DO PEDIDO
            // =====================================

            const rawRevision = req.query.revision;

            if (
                typeof rawRevision !== "string" ||

                !/^[1-9]\d*$/.test(rawRevision)
            ) {

                return respond(

                    400,

                    "Informe a revisão atual do pedido."
                );
            }

            const revision = Number(rawRevision);

            if (!Number.isSafeInteger(revision)) {

                return respond(
                    400,
                    "Revisão inválida."
                );
            }

            // =====================================
            // RECUPERAR PEDIDO SALVO
            // =====================================

            const orderScope = {

                _id: orderId,

                store: storeId,

                supplier: supplierId
            };

            const order = await FactoryOrder
                .findOne(orderScope)
                .select("+templateSha256")
                .lean();

            if (!order) {

                return respond(
                    404,
                    "Pedido não encontrado."
                );
            }

            if (order.status !== "draft") {

                return respond(

                    409,

                    "Este pedido não está disponível para exportação."
                );
            }

            if (order.revision !== revision) {

                return respond(

                    409,

                    "O pedido foi atualizado. Reabra os detalhes antes de exportar."
                );
            }

            // =====================================
            // VALIDAR MODELO VIGENTE
            // =====================================

            const supplierScope = {

                _id: supplierId,

                store: storeId,

                type: "factory",

                active: true,

                "factoryTemplateState.activeTemplateId":
                    order.template
            };

            const supplier =
                await Supplier.findOne(
                    supplierScope
                ).lean();

            if (!supplier) {

                return respond(

                    409,

                    "O modelo do pedido não está mais vigente."
                );
            }

            // =====================================
            // RECUPERAR XLSX ORIGINAL
            // =====================================

            const template =
                await FactoryTemplate.findOne({

                    _id: order.template,

                    store: storeId,

                    supplier: supplierId

                }).select("+xlsx -xml");

            if (!template?.xlsx) {

                return respond(

                    409,

                    "Arquivo original do modelo indisponível."
                );
            }

            if (

                template.sha256 !==
                    order.templateSha256 ||

                template.version !==
                    order.templateVersion

            ) {

                return respond(

                    409,

                    "A versão do modelo não corresponde ao pedido."
                );
            }

            // =====================================
            // GERAR XLSX PREENCHIDO
            // =====================================

            const original =
                Buffer.from(template.xlsx);

            const { loadFactoryOrderHeader } = require("../utils/factoryOrderWorkbookHeader");
            const workbookHeader = await loadFactoryOrderHeader(order);
            const generated =
                await generateFactoryOrderWorkbook(original, order, workbookHeader);

            if (

                !Buffer.isBuffer(generated.buffer) ||

                !generated.buffer.length ||

                generated.audit?.headerCells?.length !== 5 ||

                generated.audit
                    ?.formulaRecalculationVerified !== true ||

                generated.audit.totals
                    ?.netInCents !== order.totals.netInCents

            ) {

                return respond(

                    409,

                    "Não foi possível validar os valores da planilha."
                );
            }

            // =====================================
            // VERIFICAR ALTERACOES CONCORRENTES
            // =====================================

            const [currentOrder, currentSupplier] =
                await Promise.all([

                    FactoryOrder.exists({

                        ...orderScope,

                        status: "draft",

                        revision,

                        template: order.template,

                        templateSha256:
                            order.templateSha256
                    }),

                    Supplier.exists(
                        supplierScope
                    )
                ]);

            if (!currentOrder || !currentSupplier) {

                return respond(

                    409,

                    "O pedido ou modelo foi alterado durante a geração."
                );
            }

            // =====================================
            // DEFINIR NOME DO ARQUIVO
            // =====================================

            const storeCode =
                String(
                    req.store.code || "LOJA"
                )
                    .normalize("NFD")
                    .replace(/[\u0300-\u036f]/g, "")
                    .replace(/[^a-zA-Z0-9_-]/g, "")
                    .slice(0, 40)
                    .toUpperCase() || "LOJA";

            const filename =

                "Pedido-" +

                storeCode + "-" +

                String(order._id) +

                "-r" + revision +

                ".xlsx";

            // =====================================
            // ENVIAR ARQUIVO
            // =====================================

            res.set({

                "Content-Type":

                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",

                "Content-Disposition":

                    'attachment; filename="' +
                    filename + '"',

                "Content-Length":

                    String(generated.buffer.length),

                "X-Content-Type-Options":
                    "nosniff",

                "X-Factory-Order-Revision":
                    String(revision),

                "X-Factory-Workbook-Sha256":
                    generated.sha256
            });

            return res.status(200)
                .send(generated.buffer);

        } catch (error) {

            if (res.headersSent) {
                return next(error);
            }

            if (
                error.statusCode === 400 ||

                error.statusCode === 409
            ) {

                return respond(

                    409,

                    error.message
                );
            }

            return next(error);
        }
    };



// =====================================
// CONFIGURACAO DE EMAIL DA FABRICA
// =====================================

function factoryEmailValidationError(message) {

    return Object.assign(
        new Error(message),
        { statusCode: 400 }
    );
}

function normalizeFactoryEmail(value) {

    if (
        typeof value !== "string" ||
        /[\r\n\u0000-\u001f\u007f]/.test(value)
    ) {
        throw factoryEmailValidationError(
            "Endereço de e-mail inválido."
        );
    }

    const email = value.trim();

    if (!email) return "";

    if (
        email.length > 254 ||

        !/^[a-zA-Z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/
            .test(email)
    ) {

        throw factoryEmailValidationError(
            "Endereço de e-mail inválido."
        );
    }

    const [local, domain] = email.split("@");

    if (
        local.length > 64 ||

        local.startsWith(".") ||

        local.endsWith(".") ||

        local.includes("..") ||

        domain.split(".").some(label =>
            label.length > 63 ||

            label.startsWith("-") ||

            label.endsWith("-")
        )
    ) {

        throw factoryEmailValidationError(
            "Endereço de e-mail inválido."
        );
    }

    return local + "@" + domain.toLowerCase();
}

function factoryEmailScope(req) {

    if (
        !(

            req.currentUser?.role === "owner" ||

            (

                req.currentUser?.role === "employee" &&

                req.factoryPurchaseOperational === true
            )
        ) ||

        !req.currentUser?._id ||

        !req.store?._id ||

        !req.supplier?._id ||

        req.supplier.type !== "factory" ||

        String(req.supplier.store) !==
            String(req.store._id)
    ) {

        return null;
    }

    return {

        _id: req.supplier._id,

        store: req.store._id,

        type: "factory"
    };
}

function serializeFactoryEmailSettings(
    req,
    supplier
) {

    const stored =
        supplier.factoryOrderEmail || {};

    const recipient =
        stored.recipient || "";

    const storeName =
        String(req.store.name || "")
            .trim();

    return {

        storeId:
            String(req.store._id),

        supplierId:
            String(supplier._id),

        supplierActive:
            supplier.active === true,

        suggestedRecipient:
            supplier.email || "",

        settings: {

            recipient,

            cc:
                stored.cc || [],

            replyTo:
                stored.replyTo || "",

            revision:
                stored.revision ?? 0,

            updatedAt:
                stored.updatedAt || null
        },

        configured:
            Boolean(recipient),

        messageTemplate: {

            subject:
                "Pedido " + storeName,

            text:
                "Segue anexo pedido da " +
                storeName
        }
    };
}

// =====================================
// CONSULTAR CONFIGURACAO
// =====================================

module.exports.getFactoryOrderEmailSettings =
    async function getFactoryOrderEmailSettings(
        req,
        res,
        next
    ) {

        try {

            res.set(
                "Cache-Control",
                "private, no-store"
            );

            const scope =
                factoryEmailScope(req);

            if (!scope) {

                return res.status(403).json({

                    message:
                        "Acesso não autorizado."
                });
            }

            const Supplier =
                require("../models/suppliers");

            const supplier =
                await Supplier.findOne(scope)
                    .lean();

            if (!supplier) {

                return res.status(404).json({

                    message:
                        "Fornecedor não encontrado."
                });
            }

            return res.json(
                serializeFactoryEmailSettings(
                    req,
                    supplier
                )
            );

        } catch (error) {

            return next(error);
        }
    };

// =====================================
// SALVAR CONFIGURACAO
// =====================================

module.exports.updateFactoryOrderEmailSettings =
    async function updateFactoryOrderEmailSettings(
        req,
        res,
        next
    ) {

        try {

            res.set(
                "Cache-Control",
                "private, no-store"
            );

            const scope =
                factoryEmailScope(req);

            if (!scope) {

                return res.status(403).json({

                    message:
                        "Acesso não autorizado."
                });
            }

            const input = req.body;

            const allowed = [
                "recipient",
                "cc",
                "replyTo",
                "expectedRevision"
            ];

            if (

                !input ||

                typeof input !== "object" ||

                Array.isArray(input) ||

                Object.keys(input).some(
                    key => !allowed.includes(key)
                ) ||

                allowed.some(
                    key => !Object.hasOwn(input, key)
                )

            ) {

                throw factoryEmailValidationError(
                    "Configuração inválida."
                );
            }

            const revision =
                input.expectedRevision;

            if (

                !Number.isSafeInteger(revision) ||

                revision < 0 ||

                revision >= Number.MAX_SAFE_INTEGER

            ) {

                throw factoryEmailValidationError(
                    "Revisão da configuração inválida."
                );
            }

            const recipient =
                normalizeFactoryEmail(
                    input.recipient
                );

            const replyTo =
                normalizeFactoryEmail(
                    input.replyTo
                );

            if (

                !Array.isArray(input.cc) ||

                input.cc.length > 5

            ) {

                throw factoryEmailValidationError(
                    "Informe até cinco e-mails em cópia."
                );
            }

            const cc =
                input.cc.map(normalizeFactoryEmail);

            if (cc.some(email => !email)) {

                throw factoryEmailValidationError(
                    "E-mail em cópia inválido."
                );
            }

            const recipients = [
                recipient,
                ...cc
            ]
                .filter(Boolean)
                .map(email => email.toLowerCase());

            if (

                new Set(recipients).size !==
                recipients.length

            ) {

                throw factoryEmailValidationError(
                    "Destinatários duplicados."
                );
            }

            if (
                !recipient &&
                (cc.length || replyTo)
            ) {

                throw factoryEmailValidationError(
                    "Informe primeiro o destinatário principal."
                );
            }

            const Supplier =
                require("../models/suppliers");

            const current =
                await Supplier.findOne(scope)
                    .lean();

            if (!current) {

                return res.status(404).json({

                    message:
                        "Fornecedor não encontrado."
                });
            }

            if (!current.active) {

                return res.status(409).json({

                    message:
                        "Fornecedor inativo."
                });
            }

            const currentRevision =
                current.factoryOrderEmail
                    ?.revision ?? 0;

            if (currentRevision !== revision) {

                return res.status(409).json({

                    message:
                        "A configuração foi atualizada. Recarregue os dados."
                });
            }

            // Controle de concorrencia.
            // Fornecedores antigos podem ainda
            // nao possuir a configuracao.

            const revisionFilter =

                revision === 0

                    ? {

                        $or: [

                            {
                                "factoryOrderEmail.revision": 0
                            },

                            {
                                "factoryOrderEmail.revision": {
                                    $exists: false
                                }
                            }
                        ]
                    }

                    : {

                        "factoryOrderEmail.revision":
                            revision
                    };

            const updated =
                await Supplier.findOneAndUpdate(

                    {

                        ...scope,

                        active: true,

                        ...revisionFilter
                    },

                    {

                        $set: {

                            factoryOrderEmail: {

                                recipient,

                                cc,

                                replyTo,

                                revision:
                                    revision + 1,

                                updatedAt:
                                    new Date(),

                                updatedBy:
                                    req.currentUser._id
                            },

                            updatedBy:
                                req.currentUser._id
                        }
                    },

                    {

                        returnDocument: "after",

                        runValidators: true
                    }

                ).lean();

            if (!updated) {

                return res.status(409).json({

                    message:
                        "A configuração mudou durante a atualização."
                });
            }

            return res.json({

                message:
                    "Configuração de e-mail salva.",

                ...serializeFactoryEmailSettings(
                    req,
                    updated
                )
            });

        } catch (error) {

            if (

                error.statusCode === 400 ||

                error.name === "ValidationError"

            ) {

                return res.status(400).json({

                    message:
                        error.message
                });
            }

            return next(error);
        }
    };



// =====================================
// PREVIA DE ENVIO DO PEDIDO DA FABRICA
// =====================================

function factoryEmailPreviewError(
    statusCode,
    message
) {

    return Object.assign(

        new Error(message),

        { statusCode }
    );
}

async function buildFactoryOrderEmailPreview(
    req,
    revision
) {

    const FactoryOrder =
        require("../models/factoryOrders");

    const FactoryTemplate =
        require("../models/factoryTemplates");

    const Supplier =
        require("../models/suppliers");

    const {
        createHash
    } = require("node:crypto");

    const {
        generateFactoryOrderWorkbook
    } = require(
        "../utils/factoryOrderWorkbook"
    );

    // =====================================
    // VALIDAR ESCOPO
    // =====================================

    const scope =
        factoryEmailScope(req);

    if (!scope) {

        throw factoryEmailPreviewError(

            403,

            "Acesso não autorizado."
        );
    }

    const orderId =
        req.params.orderId;

    if (
        !/^[a-f0-9]{24}$/i.test(
            String(orderId || "")
        )
    ) {

        throw factoryEmailPreviewError(

            400,

            "Identificador do pedido inválido."
        );
    }

    if (
        !Number.isSafeInteger(revision) ||
        revision < 1
    ) {

        throw factoryEmailPreviewError(

            400,

            "Revisão do pedido inválida."
        );
    }

    const storeId = req.store._id;

    const supplierId = req.supplier._id;

    const orderScope = {

        _id: orderId,

        store: storeId,

        supplier: supplierId
    };

    // =====================================
    // RECUPERAR PEDIDO
    // =====================================

    const order =
        await FactoryOrder.findOne(
            orderScope
        )
            .select("+templateSha256")
            .lean();

    if (!order) {

        throw factoryEmailPreviewError(

            404,

            "Pedido não encontrado."
        );
    }

    if (order.status !== "draft") {

        throw factoryEmailPreviewError(

            409,

            "Somente pedidos em rascunho podem ser preparados para envio."
        );
    }



    if (order.emailDispatch !== undefined) {

        throw factoryEmailPreviewError(

            409,

            "Este pedido já possui um envio reservado ou registrado."
        );
    }

    if (order.revision !== revision) {

        throw factoryEmailPreviewError(

            409,

            "O pedido foi alterado. Reabra os detalhes."
        );
    }

    // =====================================
    // RECUPERAR FORNECEDOR E MODELO VIGENTE
    // =====================================

    const supplierScope = {

        ...scope,

        active: true,

        "factoryTemplateState.activeTemplateId":
            order.template
    };

    const supplier =
        await Supplier.findOne(
            supplierScope
        ).lean();

    if (!supplier) {

        throw factoryEmailPreviewError(

            409,

            "Fornecedor inativo ou modelo desatualizado."
        );
    }

    // =====================================
    // VALIDAR CONFIGURACAO DE EMAIL
    // =====================================

    const configuration =
        serializeFactoryEmailSettings(
            req,
            supplier
        );

    const settings =
        configuration.settings;

    const recipient =
        normalizeFactoryEmail(
            settings.recipient
        );

    if (!recipient) {

        throw factoryEmailPreviewError(

            409,

            "Configure o destinatário dos pedidos antes de continuar."
        );
    }

    if (
        !Array.isArray(settings.cc) ||
        settings.cc.length > 5 ||
        !Number.isSafeInteger(settings.revision) ||
        settings.revision < 1
    ) {

        throw factoryEmailPreviewError(

            409,

            "Configuração de e-mail inválida."
        );
    }

    const cc =
        settings.cc.map(
            normalizeFactoryEmail
        );

    const replyTo =
        normalizeFactoryEmail(
            settings.replyTo
        );

    if (cc.some(email => !email)) {

        throw factoryEmailPreviewError(

            409,

            "Destinatário em cópia inválido."
        );
    }

    const addresses =
        [recipient, ...cc].map(
            email => email.toLowerCase()
        );

    if (
        new Set(addresses).size !==
        addresses.length
    ) {

        throw factoryEmailPreviewError(

            409,

            "Destinatários duplicados."
        );
    }

    // =====================================
    // VALIDAR NOME DA UNIDADE
    // =====================================

    const storeName =
        String(req.store.name || "")
            .trim();

    if (
        !storeName ||
        /[\r\n\u0000-\u001f\u007f]/
            .test(storeName)
    ) {

        throw factoryEmailPreviewError(

            409,

            "Nome da unidade inválido."
        );
    }

    const subject =
        "Pedido " + storeName;

    const text =
        "Segue anexo pedido da " +
        storeName;

    // =====================================
    // RECUPERAR PLANILHA ORIGINAL
    // =====================================

    const template =
        await FactoryTemplate.findOne({

            _id: order.template,

            store: storeId,

            supplier: supplierId

        }).select("+xlsx -xml");

    if (
        !template?.xlsx ||

        template.sha256 !==
            order.templateSha256 ||

        template.version !==
            order.templateVersion
    ) {

        throw factoryEmailPreviewError(

            409,

            "Modelo original incompatível com o pedido."
        );
    }

    // =====================================
    // GERAR E VALIDAR ANEXO
    // =====================================

    const { loadFactoryOrderHeader } = require("../utils/factoryOrderWorkbookHeader");
    const workbookHeader = await loadFactoryOrderHeader(order);
    const generated =
        await generateFactoryOrderWorkbook(Buffer.from(template.xlsx), order, workbookHeader);

    if (

        !Buffer.isBuffer(generated.buffer) ||

        !generated.buffer.length ||

        generated.audit?.headerCells?.length !== 5 ||

        generated.audit
            ?.formulaRecalculationVerified !== true ||

        generated.audit.totals
            ?.netInCents !==
                order.totals.netInCents

    ) {

        throw factoryEmailPreviewError(

            409,

            "Não foi possível validar a planilha preenchida."
        );
    }

    // =====================================
    // CONFERIR ALTERACOES CONCORRENTES
    // =====================================

    const [currentOrder, currentSupplier] =
        await Promise.all([

            FactoryOrder.exists({

                ...orderScope,

                status: "draft",

                revision,

                template: order.template,

                templateSha256:
                    order.templateSha256
            }),

            Supplier.exists({

                ...supplierScope,

                "factoryOrderEmail.revision":
                    settings.revision
            })

        ]);

    if (!currentOrder || !currentSupplier) {

        throw factoryEmailPreviewError(

            409,

            "O pedido ou a configuração mudou durante a geração."
        );
    }

    // =====================================
    // NOME DO ARQUIVO
    // =====================================

    const storeCode =
        String(req.store.code || "LOJA")

            .normalize("NFD")

            .replace(/[\u0300-\u036f]/g, "")

            .replace(/[^a-zA-Z0-9_-]/g, "")

            .slice(0, 40)

            .toUpperCase() || "LOJA";

    const filename =

        "Pedido-" +

        storeCode + "-" +

        String(order._id) +

        "-r" + revision +

        ".xlsx";

    // =====================================
    // IDENTIFICADOR DA PREVIA
    // =====================================

    const delivery =
        factoryOrderEmailDeliveryPolicy();

    const snapshot = {

        deliveryMode:
            delivery.mode,

        from:
            delivery.from,

        formatVersion: 1,

        storeId: String(storeId),

        supplierId: String(supplierId),

        orderId: String(order._id),

        revision,

        settingsRevision:
            settings.revision,

        templateId:
            String(order.template),

        templateVersion:
            template.version,

        templateSha256:
            template.sha256,

        recipient,

        cc,

        replyTo,

        subject,

        text,

        filename,

        totals:
            generated.audit.totals,

        workbookHeader,

        quantities:
            order.items.map(item => ({

                factoryCode:
                    item.factoryCode,

                crates:
                    item.crates
            }))
    };

    const previewToken =
        createHash("sha256")

            .update(
                JSON.stringify(snapshot)
            )

            .digest("hex");

    // O buffer fica disponível somente
    // internamente para o futuro envio.
    // A rota de prévia não envia e-mails.

    return {

        snapshot,

        previewToken,

        generated
    };
}

// =====================================
// ROTA DE PREVIA
// =====================================

module.exports.previewFactoryOrderEmail =
    async function previewFactoryOrderEmail(
        req,
        res,
        next
    ) {

        try {

            res.set(
                "Cache-Control",
                "private, no-store"
            );

            const rawRevision =
                req.query.revision;

            if (

                typeof rawRevision !== "string" ||

                !/^[1-9]\d*$/
                    .test(rawRevision)

            ) {

                throw factoryEmailPreviewError(

                    400,

                    "Informe a revisão atual do pedido."
                );
            }

            const revision =
                Number(rawRevision);

            const result =
                await buildFactoryOrderEmailPreview(
                    req,
                    revision
                );

            const {
                snapshot,
                previewToken,
                generated
            } = result;

            return res.json({

                storeId:
                    snapshot.storeId,

                supplierId:
                    snapshot.supplierId,

                orderId:
                    snapshot.orderId,

                revision,

                settingsRevision:
                    snapshot.settingsRevision,

                templateVersion:
                    snapshot.templateVersion,

                previewToken,

                email: {

                    to:
                        snapshot.recipient,

                    cc:
                        snapshot.cc,

                    replyTo:
                        snapshot.replyTo,

                    subject:
                        snapshot.subject,

                    text:
                        snapshot.text
                },

                attachment: {

                    filename:
                        snapshot.filename,

                    contentType:
                        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",

                    size:
                        generated.buffer.length,

                    formulasVerified:
                        generated.audit
                            .formulaRecalculationVerified
                },

                totals:
                    snapshot.totals,

                delivery: {

                    mode:
                        snapshot.deliveryMode,

                    from:
                        snapshot.from,

                    canSend:
                        snapshot.deliveryMode !== "disabled"
                },

                previewOnly: true,

                emailSent: false
            });

        } catch (error) {

            if (

                [400, 403, 404, 409]
                    .includes(error.statusCode)

            ) {

                return res.status(
                    error.statusCode
                ).json({

                    message: error.message
                });
            }

            return next(error);
        }
    };



// =====================================
// CONTROLE PERSISTENTE DE ENVIO
// =====================================

async function reserveFactoryOrderDispatch({

    snapshot,

    previewToken,

    actorId

}) {

    const FactoryOrder =
        require("../models/factoryOrders");

    const {
        randomUUID,
        createHash
    } = require("node:crypto");

    const validObjectId = value =>

        /^[a-f0-9]{24}$/i.test(
            String(value || "")
        );

    if (

        !snapshot ||

        snapshot.formatVersion !== 1 ||

        !validObjectId(snapshot.storeId) ||

        !validObjectId(snapshot.supplierId) ||

        !validObjectId(snapshot.orderId) ||

        !validObjectId(snapshot.templateId) ||

        !validObjectId(actorId) ||

        !Number.isSafeInteger(snapshot.revision) ||

        snapshot.revision < 1 ||

        !Number.isSafeInteger(
            snapshot.settingsRevision
        ) ||

        snapshot.settingsRevision < 1 ||

        !Number.isSafeInteger(
            snapshot.templateVersion
        ) ||

        snapshot.templateVersion < 1 ||

        !/^[a-f0-9]{64}$/
            .test(snapshot.templateSha256 || "") ||

        !Number.isSafeInteger(
            snapshot.totals?.netInCents
        )

    ) {

        throw factoryEmailPreviewError(

            400,

            "Dados da reserva inválidos."
        );
    }

    const calculatedToken =
        createHash("sha256")

            .update(
                JSON.stringify(snapshot)
            )

            .digest("hex");

    if (
        calculatedToken !== previewToken
    ) {

        throw factoryEmailPreviewError(

            409,

            "A prévia não corresponde aos dados do envio."
        );
    }

    const claimId =
        randomUUID();

    const now =
        new Date();

    const dispatch = {

        status: "reserved",

        claimId,

        idempotencyKey:
            "factory-order-" +
            snapshot.orderId,

        previewToken,

        orderRevision:
            snapshot.revision,

        settingsRevision:
            snapshot.settingsRevision,

        snapshot,

        reservedBy:
            actorId,

        reservedAt:
            now,

        updatedAt:
            now,

        acceptedAt: null,

        providerId: "",

        errorCode: ""
    };

    // O filtro e a gravação são executados
    // atomicamente sobre o mesmo documento.

    const reserved =
        await FactoryOrder.findOneAndUpdate(

            {

                _id:
                    snapshot.orderId,

                store:
                    snapshot.storeId,

                supplier:
                    snapshot.supplierId,

                template:
                    snapshot.templateId,

                templateVersion:
                    snapshot.templateVersion,

                templateSha256:
                    snapshot.templateSha256,

                revision:
                    snapshot.revision,

                status:
                    "draft",

                "totals.netInCents":
                    snapshot.totals.netInCents,

                emailDispatch: {
                    $exists: false
                }
            },

            {

                $set: {
                    emailDispatch: dispatch
                }
            },

            {

                returnDocument: "after",

                runValidators: true
            }

        )
            .select("emailDispatch")
            .lean();

    if (!reserved) {

        throw factoryEmailPreviewError(

            409,

            "O pedido foi alterado ou já possui um envio registrado."
        );
    }

    return reserved.emailDispatch;
}

// =====================================
// TRANSICAO ATOMICA DE ESTADO
// =====================================

async function transitionFactoryOrderDispatch({

    storeId,

    supplierId,

    orderId,

    claimId,

    from,

    to,

    providerId = "",

    errorCode = ""

}) {

    const FactoryOrder =
        require("../models/factoryOrders");

    const allowed = {

        reserved: [
            "sending",
            "rejected"
        ],

        sending: [
            "accepted",
            "uncertain",
            "rejected"
        ],

        accepted: [],

        uncertain: [],

        rejected: []
    };

    if (

        !Object.hasOwn(allowed, from) ||

        !allowed[from].includes(to)

    ) {

        throw factoryEmailPreviewError(

            409,

            "Transição de envio não permitida."
        );
    }

    if (

        ![storeId, supplierId, orderId]
            .every(value =>
                /^[a-f0-9]{24}$/i.test(
                    String(value || "")
                )
            ) ||

        !/^[a-f0-9-]{36}$/i
            .test(claimId || "")

    ) {

        throw factoryEmailPreviewError(

            400,

            "Identificadores de envio inválidos."
        );
    }

    if (

        typeof providerId !== "string" ||

        providerId.length > 200 ||

        !/^[a-zA-Z0-9_-]*$/.test(providerId) ||

        typeof errorCode !== "string" ||

        errorCode.length > 100 ||

        !/^[a-zA-Z0-9_-]*$/.test(errorCode)

    ) {

        throw factoryEmailPreviewError(

            400,

            "Resultado do provedor inválido."
        );
    }

    if (to === "accepted" && !providerId) {

        throw factoryEmailPreviewError(

            400,

            "Identificador do provedor obrigatório."
        );
    }

    const update = {

        "emailDispatch.status":
            to,

        "emailDispatch.updatedAt":
            new Date()
    };

    if (to === "accepted") {

        update["emailDispatch.providerId"] =
            providerId;

        update["emailDispatch.acceptedAt"] =
            new Date();

        update["emailDispatch.errorCode"] =
            "";
    }

    if (
        to === "uncertain" ||
        to === "rejected"
    ) {

        update["emailDispatch.errorCode"] =

            errorCode || "UNKNOWN";

        update["emailDispatch.safeToRelease"] =

            from === "reserved" &&

            to === "rejected";

    }

    const updated =
        await FactoryOrder.findOneAndUpdate(

            {

                _id: orderId,

                store: storeId,

                supplier: supplierId,

                "emailDispatch.claimId":
                    claimId,

                "emailDispatch.status":
                    from
            },

            {

                $set: update
            },

            {

                returnDocument: "after",

                runValidators: true
            }

        )
            .select("emailDispatch")
            .lean();

    if (!updated) {

        throw factoryEmailPreviewError(

            409,

            "O estado do envio foi alterado."
        );
    }

    return updated.emailDispatch;
}

// Funcoes internas. Nenhuma rota publica
// de reserva ou envio nesta etapa.

module.exports.factoryOrderDispatchInternals =
    Object.freeze({

        reserveFactoryOrderDispatch,

        transitionFactoryOrderDispatch
    });



// =====================================
// POLITICA DE ENVIO POR AMBIENTE
// =====================================

function factoryOrderEmailDeliveryPolicy() {

    // Permitir envio real no ambiente local
    // quando explicitamente habilitado.

    if (

        factoryRealEmailTestEnvironment() &&

        process.env.FACTORY_ORDER_EMAIL_ENABLED === "true"

    ) {

        const mongoose = require("mongoose");

        if (

            process.env.FACTORY_ORDER_EMAIL_DATABASE !==
                mongoose.connection.name ||

            !process.env.RESEND_API_KEY

        ) {

            return {
                mode: "disabled",
                from: ""
            };
        }

        try {

            const from = normalizeFactoryEmail(

                process.env.FACTORY_ORDER_EMAIL_FROM || ""
            );

            if (!from) {

                return {
                    mode: "disabled",
                    from: ""
                };
            }

            return {

                mode: "live",

                from
            };

        } catch {

            return {
                mode: "disabled",
                from: ""
            };
        }
    }



    const mongoose =
        require("mongoose");

    const database =
        mongoose.connection.name || "";

    const host =
        mongoose.connection.host || "";

    const disabled = {
        mode: "disabled",
        from: ""
    };

    if (mongoose.connection.readyState !== 1) {
        return disabled;
    }

    // O banco de testes jamais pode
    // realizar chamadas reais ao Resend.

    if (database === "eskimo_approval_test") {

        if (

            ["127.0.0.1", "localhost", "::1"]
                .includes(host) &&

            process.env.PDV_TEST_ENABLED === "true"

        ) {

            return {

                mode: "simulation",

                from: "simulacao@example.com"
            };
        }

        return disabled;
    }

    // Proteger outros bancos de testes.

    if (
        /test|approval|sandbox|development|dev/i
            .test(database)
    ) {

        return disabled;
    }

    // Todas as condições abaixo precisam
    // ser atendidas para liberar produção.

    if (

        process.env.PDV_TEST_ENABLED !== "false" ||

        process.env.FACTORY_ORDER_EMAIL_ENABLED !==
            "true" ||

        !database ||

        process.env.FACTORY_ORDER_EMAIL_DATABASE !==
            database ||

        !process.env.RESEND_API_KEY

    ) {

        return disabled;
    }

    try {

        const from =
            normalizeFactoryEmail(

                process.env.FACTORY_ORDER_EMAIL_FROM ||
                ""
            );

        if (!from) {
            return disabled;
        }

        return {
            mode: "live",
            from
        };

    } catch {

        return disabled;
    }
}

// =====================================
// SERIALIZAR SITUACAO DO ENVIO
// =====================================

function serializeFactoryDispatch(dispatch) {

    if (!dispatch) {

        return {
            status: "not_sent",
            mode: null,
            simulated: false,
            acceptedByProvider: false
        };
    }

    const mode =
        dispatch.snapshot?.deliveryMode ||
        "unknown";

    return {

        status:
            dispatch.status,
        delivery: serializeFactoryEmailDelivery(dispatch),

        mode,

        simulated:
            mode === "simulation",

        acceptedByProvider:

            mode === "live" &&

            dispatch.status === "accepted",

        orderRevision:
            dispatch.orderRevision,

        settingsRevision:
            dispatch.settingsRevision,

        recipient:
            dispatch.snapshot?.recipient || "",

        filename:
            dispatch.snapshot?.filename || "",

        reservedAt:
            dispatch.reservedAt,

        updatedAt:
            dispatch.updatedAt,

        acceptedAt:
            dispatch.acceptedAt || null,

        providerId:
            dispatch.providerId || "",

        errorCode:
            dispatch.errorCode || ""
    };
}

// =====================================
// CONSULTAR SITUACAO DO ENVIO
// =====================================

module.exports.getFactoryOrderEmailStatus =
    async function getFactoryOrderEmailStatus(
        req,
        res,
        next
    ) {

        try {

            res.set(
                "Cache-Control",
                "private, no-store"
            );

            const scope =
                factoryEmailScope(req);

            if (!scope) {

                throw factoryEmailPreviewError(
                    403,
                    "Acesso não autorizado."
                );
            }

            const orderId =
                req.params.orderId;

            if (
                !/^[a-f0-9]{24}$/i.test(
                    String(orderId || "")
                )
            ) {

                throw factoryEmailPreviewError(
                    400,
                    "Pedido inválido."
                );
            }

            const FactoryOrder =
                require("../models/factoryOrders");

            const order =
                await FactoryOrder.findOne({

                    _id: orderId,

                    store: req.store._id,

                    supplier: req.supplier._id

                })
                    .select("revision emailDispatch")
                    .lean();

            if (!order) {

                throw factoryEmailPreviewError(
                    404,
                    "Pedido não encontrado."
                );
            }

            return res.json({

                storeId:
                    String(req.store._id),

                supplierId:
                    String(req.supplier._id),

                orderId:
                    String(order._id),

                revision:
                    order.revision,

                dispatch:
                    serializeFactoryDispatch(
                        order.emailDispatch
                    )
            });

        } catch (error) {

            if (
                [400, 403, 404, 409]
                    .includes(error.statusCode)
            ) {

                return res.status(
                    error.statusCode
                ).json({
                    message: error.message
                });
            }

            return next(error);
        }
    };

// =====================================
// ENVIO COM LIMITE DE ESPERA
// =====================================

async function requestFactoryResend(
    payload,
    idempotencyKey
) {

    const resend =
        require("../utils/resend");

    let timeout;

    try {

        const deadline =
            new Promise((resolve, reject) => {

                timeout = setTimeout(() => {

                    reject(
                        new Error(
                            "PROVIDER_TIMEOUT"
                        )
                    );

                }, 30000);
            });

        const result =
            await Promise.race([

                resend.emails.send(

                    payload,

                    {
                        idempotencyKey
                    }
                ),

                deadline
            ]);

        if (
            result?.error ||
            typeof result?.data?.id !== "string" ||
            !/^[a-zA-Z0-9_-]{1,200}$/
                .test(result.data.id)
        ) {

            throw new Error(
                "PROVIDER_NOT_CONFIRMED"
            );
        }

        return result.data.id;

    } finally {

        clearTimeout(timeout);
    }
}

// =====================================
// ENVIAR PEDIDO
// =====================================

module.exports.sendFactoryOrderEmail =
    async function sendFactoryOrderEmail(
        req,
        res,
        next
    ) {

        try {

            res.set(
                "Cache-Control",
                "private, no-store"
            );

            const scope =
                factoryEmailScope(req);

            if (!scope) {

                throw factoryEmailPreviewError(
                    403,
                    "Acesso não autorizado."
                );
            }

            const input =
                req.body;

            const allowed = [
                "revision",
                "previewToken",
                "confirmed"
            ];

            if (

                !input ||

                typeof input !== "object" ||

                Array.isArray(input) ||

                Object.keys(input).some(
                    key => !allowed.includes(key)
                ) ||

                !Number.isSafeInteger(input.revision) ||

                input.revision < 1 ||

                input.confirmed !== true ||

                typeof input.previewToken !== "string" ||

                !/^[a-f0-9]{64}$/
                    .test(input.previewToken)

            ) {

                throw factoryEmailPreviewError(

                    400,

                    "Confirmação de envio inválida."
                );
            }

            // =====================================
            // VALIDAR AMBIENTE
            // =====================================

            const delivery =
                factoryOrderEmailDeliveryPolicy();

            if (delivery.mode === "disabled") {

                throw factoryEmailPreviewError(

                    409,

                    "O envio de pedidos está desabilitado neste ambiente."
                );
            }

            // =====================================
            // REGERAR PREVIA E ANEXO
            // =====================================

            const preview =
                await buildFactoryOrderEmailPreview(

                    req,

                    input.revision
                );

            const {
                snapshot,
                generated,
                previewToken
            } = preview;

            if (

                previewToken !==
                    input.previewToken ||

                snapshot.deliveryMode !==
                    delivery.mode ||

                snapshot.from !==
                    delivery.from

            ) {

                throw factoryEmailPreviewError(

                    409,

                    "O pedido ou a configuração mudou. Gere uma nova prévia."
                );
            }

            const {
                createHash,
                randomUUID
            } = require("node:crypto");

            const attachmentHash =
                createHash("sha256")
                    .update(generated.buffer)
                    .digest("hex");

            if (
                attachmentHash !== generated.sha256
            ) {

                throw factoryEmailPreviewError(

                    409,

                    "Integridade do anexo inválida."
                );
            }

            // =====================================
            // MONTAR EMAIL NO BACKEND
            // =====================================

            const payload = {

                from:
                    delivery.from,

                to: [
                    snapshot.recipient
                ],

                subject:
                    snapshot.subject,

                text:
                    snapshot.text,

                attachments: [

                    {

                        filename:
                            snapshot.filename,

                        content:
                            generated.buffer
                                .toString("base64")
                    }
                ],

                tags: [

                    {

                        name: "factory_order",

                        value:
                            snapshot.orderId
                    }
                ]
            };

            if (snapshot.cc.length) {
                payload.cc = snapshot.cc;
            }

            if (snapshot.replyTo) {
                payload.replyTo =
                    snapshot.replyTo;
            }

            // =====================================
            // RESERVAR ENVIO
            // =====================================

            const dispatch =
                await reserveFactoryOrderDispatch({

                    snapshot,

                    previewToken,

                    actorId:
                        String(req.currentUser._id)
                });

            const transition = (

                from,

                to,

                extra = {}

            ) => transitionFactoryOrderDispatch({

                storeId:
                    snapshot.storeId,

                supplierId:
                    snapshot.supplierId,

                orderId:
                    snapshot.orderId,

                claimId:
                    dispatch.claimId,

                from,

                to,

                ...extra
            });

            // =====================================
            // VERIFICACAO FINAL ANTES DO ENVIO
            // =====================================

            try {

                const Supplier =
                    require("../models/suppliers");

                const FactoryOrder =
                    require("../models/factoryOrders");

                const [supplier, order] =
                    await Promise.all([

                        Supplier.exists({

                            ...scope,

                            active: true,

                            "factoryTemplateState.activeTemplateId":
                                snapshot.templateId,

                            "factoryOrderEmail.revision":
                                snapshot.settingsRevision
                        }),

                        FactoryOrder.exists({

                            _id:
                                snapshot.orderId,

                            store:
                                snapshot.storeId,

                            supplier:
                                snapshot.supplierId,

                            revision:
                                snapshot.revision,

                            status: "draft",

                            "emailDispatch.claimId":
                                dispatch.claimId,

                            "emailDispatch.status":
                                "reserved"
                        })
                    ]);

                const finalPolicy =
                    factoryOrderEmailDeliveryPolicy();

                if (

                    !supplier ||

                    !order ||

                    finalPolicy.mode !==
                        delivery.mode ||

                    finalPolicy.from !==
                        delivery.from

                ) {

                    throw new Error(
                        "PREFLIGHT_FAILED"
                    );
                }

            } catch {

                const rejected =
                    await transition(

                        "reserved",

                        "rejected",

                        {
                            errorCode:
                                "PREFLIGHT_FAILED"
                        }
                    );

                return res.status(409).json({

                    message:

                        "O envio foi bloqueado antes de contactar o provedor.",

                    dispatch:
                        serializeFactoryDispatch(
                            rejected
                        )
                });
            }

            // =====================================
            // REGISTRAR INICIO DO ENVIO
            // =====================================

            await transition(
                "reserved",
                "sending"
            );

            let providerId;

            try {

                if (delivery.mode === "simulation") {

                    // Nenhuma chamada de rede
                    // acontece neste modo.

                    providerId =
                        "simulado-" + randomUUID();

                } else if (
                    delivery.mode === "live"
                ) {

                    providerId =
                        await requestFactoryResend(

                            payload,

                            dispatch.idempotencyKey
                        );

                } else {

                    throw new Error(
                        "DELIVERY_DISABLED"
                    );
                }

            } catch {

                // Uma falha de comunicação não
                // comprova que o email não saiu.
                // Não tentar enviar novamente.

                const uncertain =
                    await transition(

                        "sending",

                        "uncertain",

                        {
                            errorCode:
                                "PROVIDER_NOT_CONFIRMED"
                        }
                    );

                return res.status(202).json({

                    message:

                        "O resultado do envio é incerto. Não tente reenviar o pedido.",

                    dispatch:
                        serializeFactoryDispatch(
                            uncertain
                        )
                });
            }

            // =====================================
            // REGISTRAR ACEITE
            // =====================================

            const accepted =
                await transition(

                    "sending",

                    "accepted",

                    {
                        providerId
                    }
                );

            return res.json({

                storeId:
                    snapshot.storeId,

                supplierId:
                    snapshot.supplierId,

                orderId:
                    snapshot.orderId,

                revision:
                    snapshot.revision,

                message:

                    delivery.mode === "simulation"

                        ? "Envio simulado com sucesso. Nenhum e-mail real foi enviado."

                        : "Pedido aceito pelo serviço de e-mail.",

                dispatch:
                    serializeFactoryDispatch(
                        accepted
                    )
            });

        } catch (error) {

            if (

                [400, 403, 404, 409]
                    .includes(error.statusCode)

            ) {

                return res.status(
                    error.statusCode
                ).json({

                    message:
                        error.message
                });
            }

            // Se houver falha ao registrar o
            // aceite, o pedido permanece travado.
            // Nunca repetir o envio automaticamente.

            return next(error);
        }
    };




// =====================================
// RESUMO DO ENVIO PARA O HISTORICO
// =====================================

function serializeFactoryDispatchSummary(dispatch) {

    const data =
        serializeFactoryDispatch(dispatch);

    return {

        status:
            data.status,
        delivery: serializeFactoryEmailDelivery(dispatch),

        mode:
            data.mode || null,

        simulated:
            data.simulated === true,

        acceptedByProvider:
            data.acceptedByProvider === true,

        reservedAt:
            data.reservedAt || null,

        acceptedAt:
            data.acceptedAt || null,

        updatedAt:
            data.updatedAt || null
    };
}




function serializeFactoryEmailDelivery(dispatch) {

    const delivery = dispatch?.delivery;

    if (!delivery) {

        return {

            lastEvent: null,
            checkedAt: null,
            lastAttemptAt: null,
            errorCode: null
        };
    }

    return {

        lastEvent:
            delivery.lastDeliveryEvent || null,

        checkedAt:
            delivery.checkedAt || null,

        lastAttemptAt:
            delivery.lastAttemptAt || null,

        errorCode:
            delivery.errorCode || null
    };
}



// =====================================
// VALIDAR RESPOSTA DO PROVEDOR
// =====================================

function validateFactoryDeliveryResponse(
    data,
    dispatch
) {

    if (

        !data ||

        data.id !== dispatch.providerId ||

        data.subject !== dispatch.snapshot?.subject ||

        !Array.isArray(data.to) ||

        !data.to.some(email =>

            String(email).trim().toLowerCase() ===

            String(dispatch.snapshot?.recipient || "")
                .trim().toLowerCase()
        )

    ) {

        throw new Error("PROVIDER_RESPONSE_MISMATCH");
    }

    const event =
        String(data.last_event || "")
            .trim()
            .toLowerCase();

    if (!/^[a-z_]{1,80}$/.test(event)) {

        throw new Error("INVALID_DELIVERY_EVENT");
    }

    return event;
}

// =====================================
// POLITICA DE CONSULTA POR AMBIENTE
// =====================================

function factoryDeliveryLookupEnabled() {

    const mongoose =
        require("mongoose");

    const database =
        mongoose.connection.name || "";

    if (

        mongoose.connection.readyState !== 1 ||

        !database ||

        (

            !factoryRealEmailTestEnvironment() &&

            (

                /test|approval|sandbox|development|dev/i
                    .test(database) ||

                process.env.PDV_TEST_ENABLED !== "false"
            )
        )

    ) {

        return false;
    }

    return (

        process.env.FACTORY_ORDER_EMAIL_STATUS_ENABLED
            === "true" &&

        process.env.FACTORY_ORDER_EMAIL_DATABASE
            === database &&

        Boolean(
            process.env.FACTORY_ORDER_EMAIL_STATUS_API_KEY
        )
    );
}

// =====================================
// CONSULTA SOMENTE DE LEITURA AO RESEND
// =====================================

async function retrieveFactoryDelivery(
    providerId
) {

    const { Resend } = require("resend");

    const resend = new Resend(
        process.env.FACTORY_ORDER_EMAIL_STATUS_API_KEY
    );

    let timer;

    try {

        const timeout = new Promise(
            (resolve, reject) => {

                timer = setTimeout(() => {

                    reject(
                        new Error("PROVIDER_TIMEOUT")
                    );

                }, 10000);
            }
        );

        const result = await Promise.race([

            resend.emails.get(providerId),

            timeout
        ]);

        if (result?.error || !result?.data) {

            throw new Error(
                "PROVIDER_LOOKUP_FAILED"
            );
        }

        return result.data;

    } finally {

        clearTimeout(timer);
    }
}

// =====================================
// ATUALIZAR ENTREGA DO PEDIDO
// =====================================

module.exports.refreshFactoryOrderEmailDelivery =
    async function refreshFactoryOrderEmailDelivery(
        req,
        res,
        next
    ) {

        try {

            res.set(
                "Cache-Control",
                "private, no-store"
            );

            const scope = factoryEmailScope(req);

            if (!scope) {

                return res.status(403).json({
                    message: "Acesso não autorizado."
                });
            }

            const orderId = req.params.orderId;

            if (
                !/^[a-f0-9]{24}$/i.test(
                    String(orderId || "")
                )
            ) {

                return res.status(400).json({
                    message: "Pedido inválido."
                });
            }

            const FactoryOrder =
                require("../models/factoryOrders");

            const filter = {

                _id: orderId,

                store: req.store._id,

                supplier: req.supplier._id
            };

            const order =
                await FactoryOrder.findOne(filter)
                    .select("revision emailDispatch")
                    .lean();

            if (!order) {

                return res.status(404).json({
                    message: "Pedido não encontrado."
                });
            }

            const dispatch = order.emailDispatch;

            function responseData(current, extra = {}) {

                return {

                    storeId: String(req.store._id),

                    supplierId: String(req.supplier._id),

                    orderId: String(order._id),

                    revision: order.revision,

                    dispatch:
                        serializeFactoryDispatch(current),

                    ...extra
                };
            }

            // =====================================
            // SIMULACOES NUNCA CONSULTAM O RESEND
            // =====================================

            if (

                dispatch?.snapshot?.deliveryMode ===
                    "simulation"

            ) {

                return res.json(

                    responseData(dispatch, {

                        refreshed: false,

                        reason: "simulation",

                        message:

                            "Envio simulado. Nenhuma consulta ao Resend foi realizada."
                    })
                );
            }

            if (

                dispatch?.status !== "accepted" ||

                dispatch.snapshot?.deliveryMode !==
                    "live" ||

                !/^[a-zA-Z0-9_-]{1,200}$/
                    .test(dispatch.providerId || "")

            ) {

                return res.status(409).json(

                    responseData(dispatch, {

                        refreshed: false,

                        message:

                            "O pedido não possui um envio real confirmado pelo provedor."
                    })
                );
            }

            if (!factoryDeliveryLookupEnabled()) {

                return res.status(409).json(

                    responseData(dispatch, {

                        refreshed: false,

                        message:

                            "A consulta de entrega está desabilitada neste ambiente."
                    })
                );
            }

            // =====================================
            // BLOQUEAR CONSULTAS CONCORRENTES
            // =====================================

            const now = new Date();

            const cutoff = new Date(
                now.getTime() - 60000
            );

            const dispatchFilter = {

                ...filter,

                revision: order.revision,

                "emailDispatch.status": "accepted",

                "emailDispatch.providerId":
                    dispatch.providerId,

                "emailDispatch.snapshot.deliveryMode":
                    "live"
            };

            const claimed =
                await FactoryOrder.findOneAndUpdate(

                    {

                        ...dispatchFilter,

                        $or: [

                            {
                                "emailDispatch.delivery.lastAttemptAt":
                                    null
                            },

                            {
                                "emailDispatch.delivery.lastAttemptAt":
                                    { $lte: cutoff }
                            }
                        ]
                    },

                    {

                        $set: {

                            "emailDispatch.delivery.lastAttemptAt":
                                now
                        }
                    },

                    {

                        returnDocument: "after",

                        runValidators: true,

                        timestamps: false
                    }

                )
                    .select("emailDispatch")
                    .lean();

            if (!claimed) {

                return res.status(429).json({

                    message:

                        "Aguarde 60 segundos entre as consultas de entrega."
                });
            }

            const claimFilter = {

                ...dispatchFilter,

                "emailDispatch.delivery.lastAttemptAt":
                    now
            };

            // =====================================
            // CONSULTAR PROVEDOR
            // =====================================

            let event;

            try {

                const data =
                    await retrieveFactoryDelivery(
                        dispatch.providerId
                    );

                event =
                    validateFactoryDeliveryResponse(
                        data,
                        dispatch
                    );

            } catch (error) {

                const allowedErrors = [

                    "PROVIDER_TIMEOUT",

                    "PROVIDER_LOOKUP_FAILED",

                    "PROVIDER_RESPONSE_MISMATCH",

                    "INVALID_DELIVERY_EVENT"
                ];

                const errorCode =

                    allowedErrors.includes(error.message)

                        ? error.message

                        : "PROVIDER_LOOKUP_FAILED";

                const failed =
                    await FactoryOrder.findOneAndUpdate(

                        claimFilter,

                        {

                            $set: {

                                "emailDispatch.delivery.errorCode":
                                    errorCode
                            }
                        },

                        {

                            returnDocument: "after",

                            runValidators: true,

                            timestamps: false
                        }

                    )
                        .select("emailDispatch")
                        .lean();

                if (!failed) {

                    return res.status(409).json({

                        message:

                            "O estado da consulta foi alterado."
                    });
                }

                return res.status(502).json(

                    responseData(failed.emailDispatch, {

                        refreshed: false,

                        message:

                            "Não foi possível consultar o Resend. O último resultado confirmado foi preservado."
                    })
                );
            }

            // =====================================
            // REGISTRAR ULTIMO EVENTO
            // =====================================

            const updated =
                await FactoryOrder.findOneAndUpdate(

                    claimFilter,

                    {

                        $set: {

                            "emailDispatch.delivery.lastDeliveryEvent":
                                event,

                            "emailDispatch.delivery.checkedAt":
                                new Date(),

                            "emailDispatch.delivery.errorCode":
                                ""
                        }
                    },

                    {

                        returnDocument: "after",

                        runValidators: true,

                        timestamps: false
                    }

                )
                    .select("emailDispatch")
                    .lean();

            if (!updated) {

                return res.status(409).json({

                    message:

                        "O estado do pedido foi alterado durante a consulta."
                });
            }

            return res.json(

                responseData(updated.emailDispatch, {

                    refreshed: true,

                    message:

                        "Situação da entrega atualizada."
                })
            );

        } catch (error) {

            return next(error);
        }
    };

// Validador disponível para testes locais.

module.exports.factoryDeliveryInternals =
    Object.freeze({

        validateFactoryDeliveryResponse,

        factoryDeliveryLookupEnabled
    });



// =====================================
// POLITICA DE RECUPERACAO
// =====================================

const FACTORY_RECOVERY_WAIT_MS =
    120000;

const FACTORY_RECOVERY_MAX_HISTORY =
    20;

function factoryDispatchRecoveryEligibility(
    order,
    now = new Date()
) {

    const dispatch =
        order.emailDispatch;

    const history =
        order.emailDispatchHistory || [];

    if (order.status !== "draft") {

        return {

            eligible: false,

            reason: "ORDER_NOT_DRAFT"
        };
    }

    if (!dispatch) {

        return {

            eligible: false,

            reason: "NO_ACTIVE_DISPATCH"
        };
    }

    if (
        history.length >=
            FACTORY_RECOVERY_MAX_HISTORY
    ) {

        return {

            eligible: false,

            reason: "RECOVERY_LIMIT_REACHED"
        };
    }

    if (
        dispatch.providerId ||
        dispatch.acceptedAt
    ) {

        return {

            eligible: false,

            reason: "PROVIDER_ALREADY_REGISTERED"
        };
    }

    if (dispatch.status === "reserved") {

        const updatedAt =
            new Date(dispatch.updatedAt);

        if (
            !Number.isFinite(
                updatedAt.getTime()
            )
        ) {

            return {

                eligible: false,

                reason: "INVALID_RESERVATION_DATE"
            };
        }

        const availableAt = new Date(

            updatedAt.getTime() +

            FACTORY_RECOVERY_WAIT_MS
        );

        if (now < availableAt) {

            return {

                eligible: false,

                reason: "RESERVATION_STILL_RECENT",

                availableAt
            };
        }

        return {

            eligible: true,

            reason: "INTERRUPTED_RESERVATION",

            availableAt
        };
    }

    if (

        dispatch.status === "rejected" &&

        dispatch.safeToRelease === true

    ) {

        return {

            eligible: true,

            reason: "REJECTED_BEFORE_PROVIDER"
        };
    }

    return {

        eligible: false,

        reason: "MANUAL_INVESTIGATION_REQUIRED"
    };
}

// =====================================
// SERIALIZAR HISTORICO DE RECUPERACAO
// =====================================

function serializeFactoryRecovery(order) {

    const dispatch =
        order.emailDispatch;

    const history =
        order.emailDispatchHistory || [];

    return {

        orderId:
            String(order._id),

        revision:
            order.revision,

        dispatch:
            serializeFactoryDispatch(dispatch),

        claimId:
            dispatch?.claimId || null,

        recovery:
            factoryDispatchRecoveryEligibility(order),

        history:
            history.map(item => ({

                status:
                    item.dispatch?.status,

                mode:
                    item.dispatch?.snapshot?.deliveryMode ||
                    null,

                recipient:
                    item.dispatch?.snapshot?.recipient ||
                    "",

                errorCode:
                    item.dispatch?.errorCode || "",

                reservedAt:
                    item.dispatch?.reservedAt || null,

                reason:
                    item.reason,

                releasedAt:
                    item.releasedAt,

                releasedBy:
                    String(item.releasedBy),

                previousRevision:
                    item.previousRevision,

                nextRevision:
                    item.nextRevision
            }))
    };
}

// =====================================
// CONSULTAR PEDIDO PARA RECUPERACAO
// =====================================

async function findFactoryRecoveryOrder(req) {

    const scope =
        factoryEmailScope(req);

    if (!scope) {

        throw factoryEmailPreviewError(
            403,
            "Acesso não autorizado."
        );
    }

    const orderId =
        req.params.orderId;

    if (

        !/^[a-f0-9]{24}$/i.test(
            String(orderId || "")
        )

    ) {

        throw factoryEmailPreviewError(
            400,
            "Pedido inválido."
        );
    }

    const FactoryOrder =
        require("../models/factoryOrders");

    const filter = {

        _id: orderId,

        store: req.store._id,

        supplier: req.supplier._id
    };

    const order =
        await FactoryOrder.findOne(filter)
            .select("+emailDispatchHistory")
            .lean();

    if (!order) {

        throw factoryEmailPreviewError(
            404,
            "Pedido não encontrado."
        );
    }

    return {
        FactoryOrder,
        filter,
        order
    };
}

// =====================================
// CONSULTAR POSSIBILIDADE DE RECUPERACAO
// =====================================

module.exports.getFactoryOrderEmailRecovery =
    async function getFactoryOrderEmailRecovery(
        req,
        res,
        next
    ) {

        try {

            res.set(
                "Cache-Control",
                "private, no-store"
            );

            const { order } =
                await findFactoryRecoveryOrder(req);

            return res.json({

                storeId:
                    String(req.store._id),

                supplierId:
                    String(req.supplier._id),

                ...serializeFactoryRecovery(order)
            });

        } catch (error) {

            if (

                [400, 403, 404, 409]
                    .includes(error.statusCode)

            ) {

                return res.status(
                    error.statusCode
                ).json({
                    message: error.message
                });
            }

            return next(error);
        }
    };

// =====================================
// LIBERAR RESERVA COM SEGURANCA
// =====================================

module.exports.releaseFactoryOrderEmailDispatch =
    async function releaseFactoryOrderEmailDispatch(
        req,
        res,
        next
    ) {

        try {

            res.set(
                "Cache-Control",
                "private, no-store"
            );

            const {
                FactoryOrder,
                filter,
                order
            } = await findFactoryRecoveryOrder(req);

            const input =
                req.body;

            const allowed = [

                "expectedRevision",

                "claimId",

                "reason",

                "confirmed"
            ];

            if (

                !input ||

                typeof input !== "object" ||

                Array.isArray(input) ||

                Object.keys(input).some(
                    key => !allowed.includes(key)
                ) ||

                input.confirmed !== true ||

                !Number.isSafeInteger(
                    input.expectedRevision
                ) ||

                input.expectedRevision < 1 ||

                input.expectedRevision >=
                    Number.MAX_SAFE_INTEGER ||

                typeof input.claimId !== "string" ||

                !/^[a-f0-9-]{36}$/i
                    .test(input.claimId) ||

                typeof input.reason !== "string"

            ) {

                throw factoryEmailPreviewError(

                    400,

                    "Confirmação de recuperação inválida."
                );
            }

            const reason =
                input.reason.trim();

            if (

                reason.length < 10 ||

                reason.length > 500 ||

                /[\u0000-\u001f\u007f]/.test(reason)

            ) {

                throw factoryEmailPreviewError(

                    400,

                    "Informe um motivo entre 10 e 500 caracteres."
                );
            }

            const dispatch =
                order.emailDispatch;

            if (

                order.revision !==
                    input.expectedRevision ||

                !dispatch ||

                dispatch.claimId !== input.claimId

            ) {

                throw factoryEmailPreviewError(

                    409,

                    "O pedido ou a reserva foi alterado. Recarregue os detalhes."
                );
            }

            const now =
                new Date();

            const eligibility =
                factoryDispatchRecoveryEligibility(
                    order,
                    now
                );

            if (!eligibility.eligible) {

                return res.status(409).json({

                    message:

                        "Este envio não pode ser liberado com segurança.",

                    recovery:
                        eligibility
                });
            }

            // =====================================
            // FILTRO ATOMICO DE SEGURANCA
            // =====================================

            const recoveryFilter = {

                ...filter,

                status: "draft",

                revision:
                    input.expectedRevision,

                "emailDispatch.claimId":
                    input.claimId,

                "emailDispatch.status":
                    dispatch.status,

                "emailDispatch.providerId":
                    "",

                "emailDispatch.acceptedAt":
                    null,

                "emailDispatchHistory.19": {
                    $exists: false
                }
            };

            if (dispatch.status === "reserved") {

                recoveryFilter[
                    "emailDispatch.updatedAt"
                ] = {

                    $eq:
                        dispatch.updatedAt,

                    $lte:
                        new Date(
                            now.getTime() -
                            FACTORY_RECOVERY_WAIT_MS
                        )
                };

            } else if (
                dispatch.status === "rejected"
            ) {

                recoveryFilter[
                    "emailDispatch.safeToRelease"
                ] = true;

            } else {

                throw factoryEmailPreviewError(

                    409,

                    "Estado de envio não recuperável."
                );
            }

            // Se outra solicitação mudar o
            // estado para sending antes desta
            // gravação, a liberação falhará.

            const archived = {

                dispatch,

                reason,

                releasedBy:
                    req.currentUser._id,

                releasedAt:
                    now,

                previousRevision:
                    order.revision,

                nextRevision:
                    order.revision + 1
            };

            const updated =
                await FactoryOrder.findOneAndUpdate(

                    recoveryFilter,

                    {

                        $push: {

                            emailDispatchHistory:
                                archived
                        },

                        $unset: {

                            emailDispatch: 1
                        },

                        $inc: {

                            revision: 1
                        },

                        $set: {

                            updatedBy:
                                req.currentUser._id
                        }
                    },

                    {

                        returnDocument: "after",

                        runValidators: true
                    }

                )
                    .select("+emailDispatchHistory")
                    .lean();

            if (!updated) {

                throw factoryEmailPreviewError(

                    409,

                    "A reserva foi alterada durante a recuperação."
                );
            }

            return res.json({

                message:

                    "Reserva liberada. Gere uma nova prévia antes de enviar.",

                storeId:
                    String(req.store._id),

                supplierId:
                    String(req.supplier._id),

                ...serializeFactoryRecovery(updated)
            });

        } catch (error) {

            if (

                [400, 403, 404, 409]
                    .includes(error.statusCode)

            ) {

                return res.status(
                    error.statusCode
                ).json({
                    message: error.message
                });
            }

            return next(error);
        }
    };

module.exports.factoryRecoveryInternals =
    Object.freeze({

        factoryDispatchRecoveryEligibility
    });



// =====================================
// RECEBIMENTO FISICO DOS PEDIDOS
// =====================================

function factoryReceiptError(statusCode, message) {

    return Object.assign(
        new Error(message),
        { statusCode }
    );
}

function validFactoryReceiptQuantity(value) {

    return Number.isSafeInteger(value) &&
        value >= 0 &&
        value <= 1000000000;
}

// =====================================
// VALIDAR PEDIDO PARA RECEBIMENTO
// =====================================

async function findFactoryReceiptOrder(req) {

    if (

        !["owner", "employee"].includes(
            req.currentUser?.role
        ) ||

        !req.currentUser?._id ||

        !req.store?._id ||

        !req.supplier?._id ||

        req.supplier.type !== "factory" ||

        String(req.supplier.store) !==
            String(req.store._id)

    ) {

        throw factoryReceiptError(
            403,
            "Acesso ao recebimento não autorizado."
        );
    }

    const orderId = req.params.orderId;

    if (
        !/^[a-f0-9]{24}$/i.test(
            String(orderId || "")
        )
    ) {

        throw factoryReceiptError(
            400,
            "Identificador de pedido inválido."
        );
    }

    const FactoryOrder =
        require("../models/factoryOrders");

    const order = await FactoryOrder.findOne({

        _id: orderId,

        store: req.store._id,

        supplier: req.supplier._id

    }).select("+factoryReceiving").lean();

    if (!order) {

        throw factoryReceiptError(
            404,
            "Pedido não encontrado."
        );
    }

    if (order.status !== "draft") {

        throw factoryReceiptError(
            409,
            "Este pedido não está disponível para recebimento."
        );
    }

    const dispatch = order.emailDispatch;

    if (

        dispatch?.status !== "accepted" ||

        !dispatch.providerId ||

        !dispatch.acceptedAt

    ) {

        throw factoryReceiptError(
            409,
            "O pedido precisa possuir um envio confirmado."
        );
    }

    const mongoose = require("mongoose");

    const database = mongoose.connection.name || "";

    const mode = dispatch.snapshot?.deliveryMode;

    const simulationAllowed =

        mode === "simulation" &&

        database === "eskimo_approval_test" &&

        process.env.PDV_TEST_ENABLED === "true" &&

        ["127.0.0.1", "localhost", "::1"]
            .includes(mongoose.connection.host);

    const liveAllowed =

        mode === "live" &&

        (

            factoryRealEmailTestEnvironment() ||

            (process.env.PDV_TEST_ENABLED === "false" &&

        Boolean(database) &&

        !/test|approval|sandbox|development|dev/i
            .test(database))
        );

    if (!simulationAllowed && !liveAllowed) {

        throw factoryReceiptError(
            409,
            "Envio incompatível com o ambiente de recebimento."
        );
    }

    return order;
}

// =====================================
// VALIDAR ITENS ORIGINAIS
// =====================================

function factoryReceiptOrderItems(order) {

    if (
        !Array.isArray(order.items) ||
        !order.items.length
    ) {

        throw factoryReceiptError(
            409,
            "O pedido não possui produtos válidos."
        );
    }

    const items = new Map();

    for (const item of order.items) {

        const code =
            String(item.factoryCode || "");

        if (

            !/^\d{1,20}$/.test(code) ||

            items.has(code) ||

            !Number.isSafeInteger(item.crates) ||

            item.crates < 1 ||

            !Number.isSafeInteger(item.unitsPerCrate) ||

            item.unitsPerCrate < 1 ||

            !validFactoryReceiptQuantity(
                item.factoryUnits
            ) ||

            item.factoryUnits !==
                item.crates * item.unitsPerCrate

        ) {

            throw factoryReceiptError(
                409,
                "Quantidades do pedido original inconsistentes."
            );
        }

        items.set(code, item);
    }

    return items;
}

// =====================================
// PROJECAO DE ENTRADA NO ESTOQUE
// =====================================

function projectFactoryReceiptStock(item, goodUnits) {

    const mapping = item.mappingSnapshot;

    if (goodUnits === 0) {

        return {
            estimatedStockUnits: 0,
            issue: null
        };
    }

    if (

        item.mappingStatus !== "linked" ||

        !mapping?.storeProduct ||

        !mapping?.product ||

        !Number.isSafeInteger(
            mapping.stockUnitsPerCrate
        ) ||

        mapping.stockUnitsPerCrate < 1

    ) {

        return {

            estimatedStockUnits: null,

            issue: "MAPPING_REQUIRED"
        };
    }

    // Converter unidades da fábrica
    // para unidades internas do estoque.
    // Nunca arredondar uma conversão parcial.

    const numerator =

        BigInt(goodUnits) *

        BigInt(mapping.stockUnitsPerCrate);

    const denominator =
        BigInt(item.unitsPerCrate);

    if (numerator % denominator !== 0n) {

        return {

            estimatedStockUnits: null,

            issue: "FRACTIONAL_STOCK_CONVERSION"
        };
    }

    const converted =
        numerator / denominator;

    if (converted > BigInt(Number.MAX_SAFE_INTEGER)) {

        throw factoryReceiptError(
            400,
            "Quantidade de estoque acima do limite permitido."
        );
    }

    return {

        estimatedStockUnits:
            Number(converted),

        issue: null
    };
}

// =====================================
// CALCULAR CONFERENCIA
// =====================================

function calculateFactoryReceipt(order, input) {

    if (

        !input ||

        typeof input !== "object" ||

        Array.isArray(input) ||

        Object.keys(input).some(key =>

            !["expectedRevision", "items"]
                .includes(key)
        ) ||

        !Number.isSafeInteger(input.expectedRevision) ||

        input.expectedRevision < 1 ||

        !Array.isArray(input.items) ||

        !input.items.length

    ) {

        throw factoryReceiptError(
            400,
            "Dados da conferência inválidos."
        );
    }

    if (
        input.expectedRevision !== order.revision
    ) {

        throw factoryReceiptError(
            409,
            "O pedido foi atualizado. Reabra seus detalhes."
        );
    }

    const originals =
        factoryReceiptOrderItems(order);

    if (input.items.length > originals.size) {

        throw factoryReceiptError(
            400,
            "Quantidade de produtos inválida."
        );
    }

    const counted = new Map();

    for (const item of input.items) {

        if (

            !item ||

            typeof item !== "object" ||

            Array.isArray(item) ||

            Object.keys(item).some(key =>

                !["factoryCode", "goodUnits", "damagedUnits"]
                    .includes(key)
            ) ||

            typeof item.factoryCode !== "string" ||

            !originals.has(item.factoryCode) ||

            counted.has(item.factoryCode) ||

            !validFactoryReceiptQuantity(item.goodUnits) ||

            !validFactoryReceiptQuantity(item.damagedUnits) ||

            !validFactoryReceiptQuantity(
                item.goodUnits + item.damagedUnits
            )

        ) {

            throw factoryReceiptError(
                400,
                "Produto ou quantidade da conferência inválida."
            );
        }

        counted.set(
            item.factoryCode,
            item
        );
    }

    const items = [];

    const totals = {

        orderedProducts: originals.size,

        countedProducts: counted.size,

        uncountedProducts:
            originals.size - counted.size,

        orderedUnits: 0,

        goodUnits: 0,

        damagedUnits: 0,

        missingPhysicalUnits: 0,

        excessPhysicalUnits: 0,

        pendingGoodUnits: 0
    };

    for (const [code, original] of originals) {

        const expected = original.factoryUnits;

        totals.orderedUnits += expected;

        const base = {

            factoryCode: code,

            description: original.description,

            orderedCrates: original.crates,

            unitsPerCrate: original.unitsPerCrate,

            expectedUnits: expected
        };

        const received = counted.get(code);

        // Produto não conferido não é tratado
        // automaticamente como mercadoria faltante.

        if (!received) {

            items.push({

                ...base,

                counted: false,

                goodUnits: null,

                damagedUnits: null,

                status: "not_counted"
            });

            continue;
        }

        const physicalUnits =

            received.goodUnits +

            received.damagedUnits;

        const missingPhysicalUnits =
            Math.max(0, expected - physicalUnits);

        const excessPhysicalUnits =
            Math.max(0, physicalUnits - expected);

        const pendingGoodUnits =
            Math.max(0, expected - received.goodUnits);

        const stockProjection =
            projectFactoryReceiptStock(
                original,
                received.goodUnits
            );

        const issues = [];

        if (missingPhysicalUnits) {
            issues.push("MISSING");
        }

        if (received.damagedUnits) {
            issues.push("DAMAGED");
        }

        if (excessPhysicalUnits) {
            issues.push("EXCESS");
        }

        if (stockProjection.issue) {
            issues.push(stockProjection.issue);
        }

        items.push({

            ...base,

            counted: true,

            goodUnits: received.goodUnits,

            damagedUnits: received.damagedUnits,

            physicalUnits,

            missingPhysicalUnits,

            excessPhysicalUnits,

            pendingGoodUnits,

            estimatedStockUnits:
                stockProjection.estimatedStockUnits,

            issues,

            status:
                issues.length
                    ? "review_required"
                    : "matched"
        });

        totals.goodUnits += received.goodUnits;

        totals.damagedUnits += received.damagedUnits;

        totals.missingPhysicalUnits +=
            missingPhysicalUnits;

        totals.excessPhysicalUnits +=
            excessPhysicalUnits;

        totals.pendingGoodUnits +=
            pendingGoodUnits;
    }

    if (

        Object.values(totals).some(
            value => !Number.isSafeInteger(value)
        )

    ) {

        throw factoryReceiptError(
            400,
            "Totais da conferência acima do limite permitido."
        );
    }

    return {

        items,

        totals,

        requiresReview:
            items.some(item =>
                item.status === "review_required"
            ),

        partialConference:
            totals.uncountedProducts > 0 ||
            totals.pendingGoodUnits > 0,

        stockUpdated: false,

        previewOnly: true
    };
}

// =====================================
// CONSULTAR PEDIDO PARA CONFERENCIA
// =====================================

module.exports.getFactoryOrderReceiving =
    async function getFactoryOrderReceiving(req, res, next) {

        try {

            res.set(
                "Cache-Control",
                "private, no-store"
            );

            const order =
                await findFactoryReceiptOrder(req);

            const items =
                factoryReceiptOrderItems(order);

            return res.json({

                storeId: String(order.store),

                supplierId: String(order.supplier),

                orderId: String(order._id),

                revision: order.revision,

                simulated:

                    order.emailDispatch.snapshot
                        .deliveryMode === "simulation",

                canConfirmStock:

                    ["owner", "employee"].includes(
                        req.currentUser.role
                    ),

                canApproveReceiving:

                    ["owner", "employee"].includes(
                        req.currentUser.role
                    ),


                stockPostingEnabled: false,

                items: [...items.values()].map(item => ({

                    factoryCode: item.factoryCode,

                    description: item.description,

                    orderedCrates: item.crates,

                    unitsPerCrate: item.unitsPerCrate,

                    expectedUnits: item.factoryUnits
                }))
            });

        } catch (error) {

            if (
                [400, 403, 404, 409]
                    .includes(error.statusCode)
            ) {

                return res.status(error.statusCode)
                    .json({
                        message: error.message
                    });
            }

            return next(error);
        }
    };

// =====================================
// PREVIA DA CONFERENCIA
// =====================================

module.exports.previewFactoryOrderReceiving =
    async function previewFactoryOrderReceiving(
        req,
        res,
        next
    ) {

        try {

            res.set(
                "Cache-Control",
                "private, no-store"
            );

            const order =
                await findFactoryReceiptOrder(req);

            const result =
                calculateFactoryReceipt(
                    order,
                    req.body
                );

            return res.json({

                storeId: String(order.store),

                supplierId: String(order.supplier),

                orderId: String(order._id),

                revision: order.revision,

                ...result
            });

        } catch (error) {

            if (
                [400, 403, 404, 409]
                    .includes(error.statusCode)
            ) {

                return res.status(error.statusCode)
                    .json({
                        message: error.message
                    });
            }

            return next(error);
        }
    };

module.exports.factoryReceiptInternals =
    Object.freeze({

        calculateFactoryReceipt,

        projectFactoryReceiptStock
    });



// =====================================
// HISTORICO DE RECEBIMENTOS PARCIAIS
// =====================================

const FACTORY_RECEIVING_MAX_RECORDS = 100;

const FACTORY_RECEIVING_MAX_LINES = 10000;

function factoryReceivingState(order) {

    return order.factoryReceiving || {

        revision: 0,

        records: []
    };
}

function summarizeFactoryReceiving(order) {

    const originals =
        factoryReceiptOrderItems(order);

    const state =
        factoryReceivingState(order);

    const accumulated = new Map();

    for (const [code, item] of originals) {

        accumulated.set(code, {

            factoryCode: code,

            description: item.description,

            expectedUnits: item.factoryUnits,

            goodUnits: 0,

            damagedUnits: 0,

            conferences: 0,

            pendingReviewUnits: 0,

            postedUnits: 0
        });
    }

    for (const record of state.records) {

        if (record.status === "rejected") {
            continue;
        }

        for (const item of record.items) {

            const current =
                accumulated.get(item.factoryCode);

            if (!current) {

                throw factoryReceiptError(

                    409,

                    "Histórico de recebimento inconsistente."
                );
            }

            current.goodUnits += item.goodUnits;

            current.damagedUnits +=
                item.damagedUnits;

            current.conferences++;

            if (record.status === "pending_review") {

                current.pendingReviewUnits +=
                    item.goodUnits;
            }

            if (record.status === "posted") {

                current.postedUnits +=
                    item.goodUnits;
            }
        }
    }

    const items =
        [...accumulated.values()].map(item => ({

            ...item,

            pendingUnits: Math.max(

                0,

                item.expectedUnits -
                    item.goodUnits
            ),

            excessGoodUnits: Math.max(

                0,

                item.goodUnits -
                    item.expectedUnits
            ),

            counted:
                item.conferences > 0
        }));

    const totals = {

        expectedUnits: 0,

        goodUnits: 0,

        damagedUnits: 0,

        pendingUnits: 0,

        excessGoodUnits: 0,

        pendingReviewUnits: 0,

        postedUnits: 0,

        uncountedProducts: 0
    };

    for (const item of items) {

        for (const key of [

            "expectedUnits",

            "goodUnits",

            "damagedUnits",

            "pendingUnits",

            "excessGoodUnits",

            "pendingReviewUnits",

            "postedUnits"

        ]) {

            totals[key] += item[key];
        }

        if (!item.counted) {

            totals.uncountedProducts++;
        }
    }

    if (

        Object.values(totals).some(
            value =>
                !Number.isSafeInteger(value) ||
                value < 0
        )

    ) {

        throw factoryReceiptError(

            409,

            "Totais acumulados inconsistentes."
        );
    }

    let status = "not_received";

    if (state.records.some(
        record => record.status !== "rejected"
    )) {

        status = totals.pendingUnits === 0

            ? "fully_counted"

            : "partially_received";
    }

    return {

        revision: state.revision,

        status,

        recordCount: state.records.length,

        pendingReviewCount:

            state.records.filter(
                item => item.status === "pending_review"
            ).length,

        items,

        totals
    };
}

// =====================================
// SERIALIZAR RECEBIMENTOS
// =====================================

function serializeFactoryReceivingRecord(record) {

    return {
        clientRequestId: record.clientRequestId,


        _id: String(record._id),

        orderRevision:
            record.orderRevision,

        receivingRevision:
            record.receivingRevision,

        status:
            record.status,

        items:
            record.items,

        notes:
            record.notes,

        countedBy:
            String(record.countedBy),

        countedAt:
            record.countedAt,

        reviewedBy:

            record.reviewedBy

                ? String(record.reviewedBy)

                : null,

        reviewedAt:
            record.reviewedAt || null,

        reviewNotes:
            record.reviewNotes || "",

        excessAcknowledged:
            record.excessAcknowledged === true,

        postedBy: record.postedBy
            ? String(record.postedBy)
            : null,

        postedAt: record.postedAt || null


    };
}

function factoryReceivingResponse(order) {

    const state =
        factoryReceivingState(order);

    return {

        storeId: String(order.store),

        supplierId: String(order.supplier),

        orderId: String(order._id),

        revision: order.revision,

        receiving:
            summarizeFactoryReceiving(order),

        records:

            state.records.map(
                serializeFactoryReceivingRecord
            ),

        stockPostingEnabled: factoryStockPostingEnabled(),

        displayStatus: factoryOrderDisplayStatus(order)
    };
}

// =====================================
// CONSULTAR HISTORICO
// =====================================

module.exports.getFactoryReceivingRecords =
    async function getFactoryReceivingRecords(
        req,
        res,
        next
    ) {

        try {

            res.set(
                "Cache-Control",
                "private, no-store"
            );

            const order =
                await findFactoryReceiptOrder(req);

            return res.json(
                factoryReceivingResponse(order)
            );

        } catch (error) {

            if (
                [400, 403, 404, 409]
                    .includes(error.statusCode)
            ) {

                return res.status(error.statusCode)
                    .json({
                        message: error.message
                    });
            }

            return next(error);
        }
    };

// =====================================
// SALVAR NOVA ENTREGA
// =====================================

module.exports.createFactoryReceivingRecord =
    async function createFactoryReceivingRecord(
        req,
        res,
        next
    ) {

        try {

            res.set(
                "Cache-Control",
                "private, no-store"
            );

            const mongoose =
                require("mongoose");

            const { createHash } =
                require("node:crypto");

            const FactoryOrder =
                require("../models/factoryOrders");

            const order =
                await findFactoryReceiptOrder(req);

            const input = req.body;

            const allowed = [

                "expectedRevision",

                "expectedReceivingRevision",

                "confirmed",

                "acknowledgeExcess",

                "clientRequestId",

                "items",

                "notes"
            ];

            if (

                !input ||

                typeof input !== "object" ||

                Array.isArray(input) ||

                Object.keys(input).some(
                    key => !allowed.includes(key)
                ) ||

                !Number.isSafeInteger(
                    input.expectedReceivingRevision
                ) ||

                input.expectedReceivingRevision < 0 ||

                typeof input.clientRequestId !== "string" ||

                !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
                    .test(input.clientRequestId) ||

                typeof input.notes !== "string" ||

                input.notes.trim().length > 1000

            ) {

                throw factoryReceiptError(

                    400,

                    "Dados do recebimento inválidos."
                );
            }

            // Validar produtos e quantidades
            // usando o calculador já aprovado.

            calculateFactoryReceipt(order, {

                expectedRevision:
                    input.expectedRevision,

                items:
                    input.items
            });

            const items = input.items.map(item => ({

                factoryCode:
                    item.factoryCode,

                goodUnits:
                    item.goodUnits,

                damagedUnits:
                    item.damagedUnits

            })).sort((a, b) =>

                a.factoryCode.localeCompare(
                    b.factoryCode
                )
            );

            const requestId =
                input.clientRequestId.toLowerCase();

            const requestHash =
                createHash("sha256")
                    .update(JSON.stringify({

                        expectedRevision:
                            input.expectedRevision,

                        expectedReceivingRevision:
                            input.expectedReceivingRevision,

                        items,

                        notes:
                            input.notes.trim(),

                        ...(input.confirmed !== undefined

                            ? { confirmed: input.confirmed }

                            : {}),

                        ...(input.acknowledgeExcess !== undefined

                            ? {
                                acknowledgeExcess:
                                    input.acknowledgeExcess
                            }

                            : {})

                    }))
                    .digest("hex");

            const state =
                factoryReceivingState(order);

            // Repetições da mesma requisição
            // retornam o registro existente.

            function replay(currentOrder) {

                const existing =
                    factoryReceivingState(currentOrder)
                        .records.find(record =>

                            record.clientRequestId ===
                                requestId
                        );

                if (!existing) {
                    return null;
                }

                if (
                    existing.requestHash !== requestHash
                ) {

                    throw factoryReceiptError(

                        409,

                        "Identificador de recebimento reutilizado com outros dados."
                    );
                }

                return existing;
            }

            const existing =
                replay(order);

            if (existing) {

                return res.json({

                    ...factoryReceivingResponse(order),

                    record:
                        serializeFactoryReceivingRecord(
                            existing
                        ),

                    replayed: true,

                    stockUpdated: false
                });
            }

            if (

                state.revision !==
                    input.expectedReceivingRevision

            ) {

                throw factoryReceiptError(

                    409,

                    "Outro recebimento foi registrado. Atualize a conferência."
                );
            }



            // REGISTRO COM LANCAMENTO AUTOMATICO

            if (!factoryStockPostingEnabled()) {

                throw factoryReceiptError(

                    409,

                    "O lançamento automático não está liberado neste ambiente."
                );
            }

            if (

                input.confirmed !== true ||

                typeof input.acknowledgeExcess !== "boolean"

            ) {

                throw factoryReceiptError(

                    400,

                    "Confirme as quantidades do recebimento."
                );
            }

            if (state.records.some(record =>

                ["pending_review", "approved"]
                    .includes(record.status)

            )) {

                throw factoryReceiptError(

                    409,

                    "Conclua ou rejeite os recebimentos anteriores antes de registrar uma nova entrega."
                );
            }

            const summary =
                summarizeFactoryReceiving(order);

            const excessItems = items.filter(item => {

                const previous = summary.items.find(

                    value =>
                        value.factoryCode === item.factoryCode
                );

                return item.goodUnits >
                    previous.pendingUnits;
            });

            if (

                excessItems.length > 0 &&

                input.acknowledgeExcess !== true

            ) {

                throw factoryReceiptError(

                    409,

                    "Confirme as quantidades excedentes antes de registrar."
                );
            }

            const totalLines =
                state.records.reduce(

                    (sum, record) =>
                        sum + record.items.length,

                    0
                );

            if (

                state.records.length >=
                    FACTORY_RECEIVING_MAX_RECORDS ||

                totalLines + items.length >
                    FACTORY_RECEIVING_MAX_LINES

            ) {

                throw factoryReceiptError(

                    409,

                    "Limite de registros de recebimento atingido."
                );
            }

            const record = {

                _id:
                    new mongoose.Types.ObjectId(),

                clientRequestId:
                    requestId,

                requestHash,

                orderRevision:
                    order.revision,

                receivingRevision:
                    state.revision + 1,

                status:
                    "pending_review",

                items,

                notes:
                    input.notes.trim(),

                countedBy:
                    req.currentUser._id,

                countedAt:
                    new Date()
            };

            // Conferir totais acumulados antes
            // de gravar qualquer informação.

            summarizeFactoryReceiving({

                ...order,

                factoryReceiving: {

                    revision: state.revision + 1,

                    records: [

                        ...state.records,

                        record
                    ]
                }
            });

            // =====================================
            // GRAVACAO ATOMICA
            // =====================================

            const filter = {

                _id:
                    order._id,

                store:
                    order.store,

                supplier:
                    order.supplier,

                status:
                    "draft",

                revision:
                    input.expectedRevision,

                "emailDispatch.status":
                    "accepted",

                "emailDispatch.claimId":
                    order.emailDispatch.claimId,

                "factoryReceiving.records.clientRequestId": {

                    $ne: requestId
                }
            };

            if (state.revision === 0) {

                filter.$or = [

                    {
                        "factoryReceiving.revision": 0
                    },

                    {
                        "factoryReceiving.revision": {
                            $exists: false
                        }
                    }
                ];

            } else {

                filter["factoryReceiving.revision"] =
                    state.revision;
            }



            const session = await mongoose.startSession();

            let updated = null;

            try {

                await session.withTransaction(async () => {

                    updated = null;

const saved =
                await FactoryOrder.findOneAndUpdate(

                    filter,

                    {

                        $push: {

                            "factoryReceiving.records":
                                record
                        },

                        $inc: {

                            "factoryReceiving.revision":
                                1
                        }
                    },

                    {

                        session,
                        returnDocument: "after",

                        runValidators: true
                    }

                )
                    .select("+factoryReceiving")
                    .lean();



                    if (!saved) return;

                    const savedState =
                        factoryReceivingState(saved);

                    const savedRecord =
                        savedState.records.find(item =>

                            String(item._id) ===
                                String(record._id)
                        );

                    if (!savedRecord) {

                        throw factoryReceiptError(

                            409,

                            "Registro do recebimento não localizado."
                        );
                    }

                    updated = await applyFactoryReceivingStockReview({

                        order: saved,

                        record: savedRecord,

                        state: savedState,

                        decision: "approved",

                        actorId: req.currentUser._id,

                        notes: "",

                        excessAcknowledged:

                            excessItems.length > 0 &&

                            input.acknowledgeExcess === true,

                        session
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

                await session.endSession();
            }

            if (!updated) {

                // Verificar se uma requisição
                // idêntica acabou de ser concluída.

                const current =
                    await findFactoryReceiptOrder(req);

                const repeated =
                    replay(current);

                if (repeated) {

                    return res.json({

                        ...factoryReceivingResponse(current),

                        record:
                            serializeFactoryReceivingRecord(
                                repeated
                            ),

                        replayed: true,

                        stockUpdated: false
                    });
                }

                throw factoryReceiptError(

                    409,

                    "A conferência foi alterada simultaneamente. Atualize os dados."
                );
            }

            return res.status(201).json({

                ...factoryReceivingResponse(updated),

                record:

                    serializeFactoryReceivingRecord(

                        factoryReceivingState(updated)
                            .records.find(item =>

                                String(item._id) ===
                                    String(record._id)
                            )
                    ),

                replayed: false,
                stockUpdated: true,

                message:

                    "Recebimento registrado e lançado no estoque."
            });

        } catch (error) {

            if (
                [400, 403, 404, 409]
                    .includes(error.statusCode)
            ) {

                return res.status(error.statusCode)
                    .json({
                        message: error.message
                    });
            }

            return next(error);
        }
    };

module.exports.factoryReceivingInternals =
    Object.freeze({

        summarizeFactoryReceiving
    });



// =====================================
// APROVACAO DE RECEBIMENTOS DA FABRICA
// =====================================

module.exports.reviewFactoryReceivingRecord =
    async function reviewFactoryReceivingRecord(
        req,
        res,
        next
    ) {

        try {

            res.set(
                "Cache-Control",
                "private, no-store"
            );

            // Este método já valida o acesso
            // de proprietário ou funcionário.

            const order =
                await findFactoryReceiptOrder(req);

            const input = req.body;

            const allowed = [

                "expectedRevision",

                "expectedReceivingRevision",

                "decision",

                "confirmed",

                "acknowledgeExcess",

                "notes"
            ];

            if (

                !input ||

                typeof input !== "object" ||

                Array.isArray(input) ||

                Object.keys(input).some(
                    key => !allowed.includes(key)
                ) ||

                !Number.isSafeInteger(
                    input.expectedRevision
                ) ||

                input.expectedRevision < 1 ||

                !Number.isSafeInteger(
                    input.expectedReceivingRevision
                ) ||

                input.expectedReceivingRevision < 1 ||

                input.expectedReceivingRevision >=
                    Number.MAX_SAFE_INTEGER ||

                !["approve", "reject"]
                    .includes(input.decision) ||

                input.confirmed !== true ||

                typeof input.acknowledgeExcess !==
                    "boolean" ||

                typeof input.notes !== "string" ||

                input.notes.trim().length > 500

            ) {

                throw factoryReceiptError(

                    400,

                    "Dados da aprovação inválidos."
                );
            }

            const recordId =
                req.params.recordId;

            if (
                !/^[a-f0-9]{24}$/i.test(
                    String(recordId || "")
                )
            ) {

                throw factoryReceiptError(

                    400,

                    "Identificador da conferência inválido."
                );
            }

            const state =
                factoryReceivingState(order);

            if (

                order.revision !==
                    input.expectedRevision ||

                state.revision !==
                    input.expectedReceivingRevision

            ) {

                throw factoryReceiptError(

                    409,

                    "A conferência foi atualizada. Recarregue os dados."
                );
            }

            const record =
                state.records.find(item =>

                    String(item._id) ===
                        String(recordId)
                );

            if (!record) {

                throw factoryReceiptError(

                    404,

                    "Conferência não encontrada."
                );
            }

            if (


                (
                    record.status !== "pending_review" &&
                    !(
                        record.status === "approved" &&
                        input.decision === "approve"
                    )
                ) ||


                record.orderRevision !==
                    order.revision

            ) {

                throw factoryReceiptError(

                    409,

                    "Esta conferência não está disponível para aprovação."
                );
            }

            // =====================================
            // VALIDAR QUANTIDADES EXCEDENTES
            // =====================================

            const excessItems = [];

            if (input.decision === "approve") {

                const originals =
                    factoryReceiptOrderItems(order);

                const approved = new Map();

                for (const previous of state.records) {

                    if (
                        String(previous._id) === String(record._id)
                    ) continue;


                    if (

                        !["approved", "posted"]
                            .includes(previous.status)

                    ) continue;

                    for (const item of previous.items) {

                        approved.set(

                            item.factoryCode,

                            (approved.get(
                                item.factoryCode
                            ) || 0) +

                            item.goodUnits
                        );
                    }
                }

                for (const item of record.items) {

                    const original =
                        originals.get(item.factoryCode);

                    if (!original) {

                        throw factoryReceiptError(

                            409,

                            "Produto da conferência não encontrado."
                        );
                    }

                    const previousUnits =
                        approved.get(
                            item.factoryCode
                        ) || 0;

                    const remaining = Math.max(

                        0,

                        original.factoryUnits -
                            previousUnits
                    );

                    if (item.goodUnits > remaining) {

                        excessItems.push({

                            factoryCode:
                                item.factoryCode,

                            description:
                                original.description,

                            excessUnits:
                                item.goodUnits - remaining
                        });
                    }
                }

                if (

                    excessItems.length &&

                    !input.acknowledgeExcess

                ) {

                    return res.status(409).json({

                        message:

                            "Existem unidades excedentes. Confirme a divergência antes de aprovar.",

                        code:
                            "EXCESS_CONFIRMATION_REQUIRED",

                        excessItems
                    });
                }
            }

            // =====================================
            // APROVACAO ATOMICA
            // =====================================

            const FactoryOrder =
                require("../models/factoryOrders");

            const decision =

                input.decision === "approve"

                    ? "approved"

                    : "rejected";



            const mongoose = require("mongoose");

            const session = await mongoose.startSession();

            let updated;

            try {

                await session.withTransaction(async () => {

                    updated = await applyFactoryReceivingStockReview({

                        order,

                        record,

                        state,

                        decision,

                        actorId: req.currentUser._id,

                        notes: input.notes.trim(),

                        excessAcknowledged:

                            decision === "approved" &&
                            input.acknowledgeExcess &&
                            excessItems.length > 0,

                        session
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

                await session.endSession();
            }

            if (!updated) {

                throw factoryReceiptError(
                    409,
                    "Lancamento nao confirmado."
                );
            }

            const reviewed =
                factoryReceivingState(updated)
                    .records.find(item =>

                        String(item._id) ===
                            String(recordId)
                    );

            return res.json({

                ...factoryReceivingResponse(updated),

                record:
                    serializeFactoryReceivingRecord(
                        reviewed
                    ),

                stockUpdated: decision === "approved",

                message:

                    decision === "approved"

                        ? "Recebimento aprovado e lançado no estoque."

                        : "Conferência rejeitada. As quantidades foram retiradas do recebimento acumulado."
            });

        } catch (error) {

            if (

                [400, 403, 404, 409]
                    .includes(error.statusCode)

            ) {

                return res.status(error.statusCode)
                    .json({
                        message: error.message
                    });
            }

            return next(error);
        }
    };



function factoryOrderDisplayStatus(order) {

    if (order.status === "cancelled") {
        return "cancelled";
    }

    const dispatch = order.emailDispatch;

    if (!dispatch) {
        return "draft";
    }

    if (
        ["reserved", "sending"].includes(dispatch.status)
    ) {
        return "sending";
    }

    if (dispatch.status === "uncertain") {
        return "send_uncertain";
    }

    if (dispatch.status === "rejected") {
        return "send_blocked";
    }

    if (dispatch.status !== "accepted") {
        return "unknown";
    }

    const records = (
        order.factoryReceiving?.records || []
    ).filter(record => record.status !== "rejected");

    if (!records.length) {
        return "awaiting_receiving";
    }

    if (
        !Array.isArray(order.items) ||
        !order.items.length
    ) {

        return "unknown";
    }

    const received = new Map();
    const posted = new Map();

    for (const record of records) {

        for (const item of record.items) {

            received.set(

                item.factoryCode,

                (received.get(item.factoryCode) || 0) +
                    item.goodUnits
            );

            if (record.status === "posted") {

                posted.set(

                    item.factoryCode,

                    (posted.get(item.factoryCode) || 0) +
                        item.goodUnits
                );
            }
        }
    }

    const fullyReceived = order.items.every(item =>

        (received.get(item.factoryCode) || 0) >=
            item.factoryUnits
    );

    const fullyPosted = order.items.every(item =>

        (posted.get(item.factoryCode) || 0) >=
            item.factoryUnits
    );

    const pendingReview = records.some(record =>

        record.status === "pending_review"
    );

    const pendingStock = records.some(record =>

        record.status === "approved"
    );

    if (!fullyReceived) {
        return "partially_received";
    }

    if (pendingReview) {
        return "awaiting_approval";
    }

    if (pendingStock) {
        return "awaiting_stock";
    }

    if (fullyPosted) {
        return "completed";
    }

    return "unknown";
}

module.exports.factoryOrderDisplayStatus =
    factoryOrderDisplayStatus;



// =====================================
// ENTRADA DE MERCADORIAS DA FABRICA
// =====================================

async function moveFactoryReceivingRecordStock(

    order,

    record,

    actorId,

    session

) {

    if (!session?.inTransaction()) {

        throw factoryReceiptError(

            409,

            "A entrada de mercadorias exige uma transação."
        );
    }

    if (

        order.status !== "draft" ||

        order.emailDispatch?.status !== "accepted" ||

        !["pending_review", "approved"]
            .includes(record.status) ||

        record.orderRevision !== order.revision ||

        !actorId ||

        !record._id ||

        !order.factoryReceiving?.records?.some(item =>

            String(item._id) === String(record._id) &&

            item.status === record.status
        )

    ) {

        throw factoryReceiptError(

            409,

            "Recebimento indisponível para entrada no estoque."
        );
    }

    const StoreProduct =
        require("../models/storeProducts");

    const FactoryProductMapping =
        require("../models/factoryProductMappings");

    const StockMovement =
        require("../models/stockMovements");

    const moveStock =
        require("../utils/moveStock");

    const previousMovement =
        await StockMovement.exists({

            store: order.store,

            factoryOrder: order._id,

            factoryReceivingRecord: record._id

        }).session(session);

    if (previousMovement) {

        throw factoryReceiptError(

            409,

            "Já existe movimentação para esta conferência."
        );
    }

    // Revalidar os dados armazenados
    // antes de alterar qualquer produto.

    calculateFactoryReceipt(order, {

        expectedRevision: order.revision,

        items: record.items.map(item => ({

            factoryCode:
                item.factoryCode,

            goodUnits:
                item.goodUnits,

            damagedUnits:
                item.damagedUnits
        }))
    });

    const originals =
        factoryReceiptOrderItems(order);

    const plan = [];

    // =====================================
    // VALIDAR TODAS AS VINCULACOES
    // =====================================

    for (const item of record.items) {

        // Avariados não entram no estoque.

        if (item.goodUnits === 0) {
            continue;
        }

        const original =
            originals.get(item.factoryCode);

        const projection =
            projectFactoryReceiptStock(

                original,

                item.goodUnits
            );

        if (

            projection.issue ||

            !Number.isSafeInteger(
                projection.estimatedStockUnits
            ) ||

            projection.estimatedStockUnits < 1

        ) {

            throw factoryReceiptError(

                409,

                "Vinculação ou conversão inválida: " +

                    original.description
            );
        }

        const snapshot =
            original.mappingSnapshot;

        // Confirmar que a vinculação não
        // foi alterada após o pedido.

        const mapping =
            await FactoryProductMapping.findOne({

                _id: snapshot.mapping,

                store: order.store,

                supplier: order.supplier,

                factoryCode: item.factoryCode,

                active: true,

                revision: snapshot.revision,

                product: snapshot.product,

                storeProduct: snapshot.storeProduct,

                stockUnitsPerCrate:
                    snapshot.stockUnitsPerCrate,

                confirmedUnitsPerCrate:
                    original.unitsPerCrate

            })
                .session(session)
                .lean();

        if (!mapping) {

            throw factoryReceiptError(

                409,

                "A vinculação precisa ser revisada: " +

                    original.description
            );
        }

        const product =
            await StoreProduct.findOne({

                _id: snapshot.storeProduct,

                store: order.store,

                product: snapshot.product

            })
                .session(session)
                .lean();

        if (

            !product ||

            !Number.isFinite(product.stock) ||

            product.stock < 0 ||

            product.stock +
                projection.estimatedStockUnits >
                    Number.MAX_SAFE_INTEGER

        ) {

            throw factoryReceiptError(

                409,

                "Produto interno ou estoque inválido: " +

                    original.description
            );
        }

        plan.push({

            factoryCode:
                item.factoryCode,

            storeProductId:
                product._id,

            productId:
                product.product,

            quantity:
                projection.estimatedStockUnits
        });
    }

    // =====================================
    // EXECUTAR MOVIMENTACOES
    // =====================================

    const movements = [];

    for (const item of plan) {

        const result = await moveStock({

            storeProductId:
                item.storeProductId,

            type: "purchase",

            direction: "in",

            quantity:
                item.quantity,

            reason:

                "Recebimento do pedido #" +

                String(order._id)
                    .slice(-8)
                    .toUpperCase(),

            employee: actorId,

            session,

            factoryReceipt: {

                orderId: order._id,

                recordId: record._id,

                code: item.factoryCode,

                storeId: order.store,

                productId: item.productId
            }
        });

        if (

            !Number.isFinite(result.stockAfter) ||

            result.stockAfter > Number.MAX_SAFE_INTEGER

        ) {

            throw factoryReceiptError(

                409,

                "Quantidade de estoque acima do limite permitido."
            );
        }

        movements.push({

            movementId:
                String(result.movement._id),

            factoryCode:
                item.factoryCode,

            storeProductId:
                String(item.storeProductId),

            quantity:
                item.quantity,

            stockBefore:
                result.stockBefore,

            stockAfter:
                result.stockAfter
        });
    }

    return movements;
}

// Disponível para os testes internos.
// Ainda não conectado à rota de aprovação.

module.exports.factoryStockInternals =
    Object.freeze({

        moveFactoryReceivingRecordStock
    });



function factoryStockPostingEnabled() {

    const mongoose = require("mongoose");
    const connection = mongoose.connection;

    // Nesta etapa, permitir somente
    // no banco local de aprovacao.

    return connection.readyState === 1 &&
        connection.name === "eskimo_approval_test" &&
        ["127.0.0.1", "localhost", "::1"]
            .includes(connection.host) &&
        process.env.PDV_TEST_ENABLED === "true";
}

async function applyFactoryReceivingStockReview({

    order,
    record,
    state,
    decision,
    actorId,
    notes,
    excessAcknowledged,
    session

}) {

    const FactoryOrder = require("../models/factoryOrders");

    const StockMovement = require("../models/stockMovements");

    if (!session?.inTransaction()) {
        throw factoryReceiptError(
            409,
            "Transacao de estoque obrigatoria."
        );
    }

    const posting = decision === "approved";

    const legacy = record.status === "approved";

    if (
        !["approved", "rejected"].includes(decision) ||
        (
            record.status !== "pending_review" &&
            !(posting && legacy)
        )
    ) {
        throw factoryReceiptError(
            409,
            "Conferencia indisponivel para revisao."
        );
    }

    if (posting && !factoryStockPostingEnabled()) {
        throw factoryReceiptError(
            409,
            "Lancamento automatico ainda nao liberado neste ambiente."
        );
    }

    if (legacy && (!record.reviewedBy || !record.reviewedAt)) {
        throw factoryReceiptError(
            409,
            "Aprovacao anterior sem auditoria valida."
        );
    }

    const now = new Date();

    const changes = {
        "factoryReceiving.records.$.status":
            posting ? "posted" : "rejected"
    };

    // Preservar os dados da aprovacao antiga.

    if (!legacy) {

        changes["factoryReceiving.records.$.reviewedBy"] =
            actorId;

        changes["factoryReceiving.records.$.reviewedAt"] =
            now;

        changes["factoryReceiving.records.$.reviewNotes"] =
            notes;
    }

    changes["factoryReceiving.records.$.excessAcknowledged"] =
        posting &&
        (excessAcknowledged || record.excessAcknowledged === true);

    if (posting) {

        changes["factoryReceiving.records.$.postedBy"] =
            actorId;

        changes["factoryReceiving.records.$.postedAt"] =
            now;
    }

    // Reservar a revisao dentro da transacao.
    // Outra aprovacao concorrente nao podera
    // utilizar a mesma revisao.

    const updated = await FactoryOrder.findOneAndUpdate({

        _id: order._id,

        store: order.store,

        supplier: order.supplier,

        status: "draft",

        revision: order.revision,

        "emailDispatch.status": "accepted",

        "emailDispatch.claimId":
            order.emailDispatch.claimId,

        "factoryReceiving.revision": state.revision,

        "factoryReceiving.records": {

            $elemMatch: {

                _id: record._id,

                status: record.status,

                orderRevision: order.revision
            }
        }

    }, {

        $set: changes,

        $inc: {
            "factoryReceiving.revision": 1
        }

    }, {

        session,

        returnDocument: "after",

        runValidators: true

    })
        .select("+factoryReceiving")
        .lean();

    if (!updated) {

        throw factoryReceiptError(
            409,
            "Conferencia alterada simultaneamente ou ja processada."
        );
    }

    if (!posting) {
        return updated;
    }

    // Nao lancar novamente um recebimento
    // que ja possui movimentacoes associadas.

    const existing = await StockMovement.exists({

        factoryOrder: order._id,

        $or: [

            {
                factoryReceivingRecord: record._id
            },

            {
                factoryReceivingRecord: null
            }
        ]

    }).session(session);

    if (existing) {

        throw factoryReceiptError(
            409,
            "Existem movimentacoes anteriores. Revise o historico antes de lancar."
        );
    }

    const movements =
        await moveFactoryReceivingRecordStock(
            order,
            record,
            actorId,
            session
        );

    const originals = factoryReceiptOrderItems(order);

    const expected = new Map();

    for (const item of record.items) {

        if (item.goodUnits === 0) continue;

        const original = originals.get(item.factoryCode);

        const projection = projectFactoryReceiptStock(
            original,
            item.goodUnits
        );

        if (
            projection.issue ||
            !Number.isSafeInteger(projection.estimatedStockUnits) ||
            projection.estimatedStockUnits <= 0
        ) {

            throw factoryReceiptError(
                409,
                "Conversao de estoque invalida."
            );
        }

        expected.set(
            item.factoryCode,
            projection.estimatedStockUnits
        );
    }

    if (!Array.isArray(movements) ||
        movements.length !== expected.size) {

        throw factoryReceiptError(
            409,
            "Movimentacoes geradas inconsistentes."
        );
    }

    // Conferir as movimentacoes persistidas
    // antes de confirmar a transacao.

    const persisted = await StockMovement.find({

        factoryOrder: order._id,

        factoryReceivingRecord: record._id

    })
        .session(session)
        .lean();

    if (persisted.length !== expected.size) {

        throw factoryReceiptError(
            409,
            "Historico de estoque incompleto."
        );
    }

    for (const movement of persisted) {

        const original = originals.get(movement.factoryCode);

        if (

            !expected.has(movement.factoryCode) ||

            movement.quantity !==
                expected.get(movement.factoryCode) ||

            String(movement.store) !==
                String(order.store) ||

            String(movement.storeProduct) !==
                String(original.mappingSnapshot.storeProduct) ||

            String(movement.product) !==
                String(original.mappingSnapshot.product) ||

            movement.type !== "purchase" ||

            movement.direction !== "in" ||

            movement.stockAfter !==
                movement.stockBefore + movement.quantity

        ) {

            throw factoryReceiptError(
                409,
                "Movimentacao de estoque divergente."
            );
        }

        expected.delete(movement.factoryCode);
    }

    if (expected.size !== 0) {

        throw factoryReceiptError(
            409,
            "Existem produtos sem movimentacao."
        );
    }

    return updated;
}

module.exports.factoryStockReviewInternals = Object.freeze({
    applyFactoryReceivingStockReview,
    factoryStockPostingEnabled
});



function factoryRealEmailTestEnvironment() {

    const mongoose = require("mongoose");

    const connection = mongoose.connection;

    return (

        connection.readyState === 1 &&

        connection.name === "eskimo_approval_test" &&

        ["127.0.0.1", "localhost", "::1"]
            .includes(connection.host) &&

        process.env.PDV_TEST_ENABLED === "true"
    );
}

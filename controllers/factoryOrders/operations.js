const FactoryOrder = require("../../models/factoryOrders");

const { fail, validId, validateBody, validRevision, normalizeInput, creationHash } = require("../../utils/factoryOrders/validation");

const { scope, handleError, noCache } = require("../../utils/factoryOrders/access");

const { factoryOrderDisplayStatus } = require("../../utils/factoryOrders/status");

const { prepareOrder, assertActiveTemplate, mappingSummary } = require("../../services/factoryOrders/preparation");

const { serializeFactoryDispatchSummary } = require("../../utils/factoryOrders/dispatchSerialization");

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


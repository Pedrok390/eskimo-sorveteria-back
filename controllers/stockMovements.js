const mongoose = require("mongoose");

const {
    randomUUID
} = require("node:crypto");

const StockMovement = require(
    "../models/stockMovements"
);

const StoreProduct = require(
    "../models/storeProducts"
);

const moveStock = require(
    "../utils/moveStock"
);

// =====================================
// CONFIGURAÇÕES
// =====================================

const MANUAL_TYPES = [
    "purchase",
    "adjustment",
    "loss"
];

const DIRECTIONS = [
    "in",
    "out"
];

const MAX_REASON_LENGTH = 500;

// =====================================
// CRIAR MOVIMENTAÇÃO DE ESTOQUE
// =====================================

module.exports.createStockMovement =
    async (req, res, next) => {

        let session = null;

        try {

            // =====================================
            // VALIDAR ACESSO
            // =====================================

            if (
                !req.store ||
                req.currentUser?.role !== "owner"
            ) {
                return res.status(403).send({
                    message: "Operação não autorizada"
                });
            }

            const {
                storeProductId,
                type,
                direction,
                quantity,
                reason = ""
            } = req.body || {};

            // =====================================
            // VALIDAR PRODUTO
            // =====================================

            if (
                typeof storeProductId !== "string" ||
                !mongoose.isValidObjectId(
                    storeProductId
                )
            ) {
                return res.status(400).send({
                    message: "Produto da unidade inválido"
                });
            }

            // =====================================
            // VALIDAR TIPO
            // =====================================

            if (!MANUAL_TYPES.includes(type)) {
                return res.status(400).send({
                    message: "Tipo de movimentação inválido"
                });
            }

            // =====================================
            // VALIDAR DIREÇÃO
            // =====================================

            if (!DIRECTIONS.includes(direction)) {
                return res.status(400).send({
                    message: "Direção inválida"
                });
            }

            if (
                type === "purchase" &&
                direction !== "in"
            ) {
                return res.status(400).send({
                    message:
                        "Uma compra deve ser uma entrada de estoque"
                });
            }

            if (
                type === "loss" &&
                direction !== "out"
            ) {
                return res.status(400).send({
                    message:
                        "Uma perda deve ser uma saída de estoque"
                });
            }

            // =====================================
            // VALIDAR QUANTIDADE
            // =====================================

            if (
                typeof quantity !== "number" &&
                (
                    typeof quantity !== "string" ||
                    !/^\d+$/.test(quantity.trim())
                )
            ) {
                return res.status(400).send({
                    message: "Quantidade inválida"
                });
            }

            const numericQuantity =
                Number(quantity);

            if (
                !Number.isSafeInteger(
                    numericQuantity
                ) ||
                numericQuantity <= 0
            ) {
                return res.status(400).send({
                    message:
                        "Informe uma quantidade inteira maior que zero"
                });
            }

            // =====================================
            // VALIDAR JUSTIFICATIVA
            // =====================================

            if (
                typeof reason !== "string" ||
                reason.length > MAX_REASON_LENGTH
            ) {
                return res.status(400).send({
                    message: "Justificativa inválida"
                });
            }

            const normalizedReason =
                reason.trim();

            if (
                ["adjustment", "loss"].includes(type) &&
                !normalizedReason
            ) {
                return res.status(400).send({
                    message:
                        "Informe o motivo da perda ou do ajuste"
                });
            }

            // =====================================
            // INICIAR TRANSAÇÃO
            // =====================================

            session =
                await mongoose.startSession();

            let result;

            await session.withTransaction(
                async () => {

                    // Confirmar que o produto
                    // pertence à unidade autorizada.

                    const product =
                        await StoreProduct.findOne({
                            _id: storeProductId,

                            store: req.store._id
                        })
                            .select("_id store")
                            .session(session);

                    if (!product) {
                        throw Object.assign(
                            new Error(
                                "Produto não encontrado nesta unidade"
                            ),
                            {
                                statusCode: 404
                            }
                        );
                    }

                    // Atualização do estoque e
                    // registro da movimentação
                    // na mesma transação.

                    result = await moveStock({
                        storeProductId:
                            product._id,

                        type,

                        direction,

                        quantity:
                            numericQuantity,

                        reason:
                            normalizedReason,

                        employee:
                            req.currentUser._id,

                        session
                    });
                }
            );

            // =====================================
            // RESULTADO
            // =====================================

            return res.status(201).send({
                message:
                    "Movimentação realizada com sucesso",

                movement:
                    result.movement,

                stockBefore:
                    result.stockBefore,

                stockAfter:
                    result.stockAfter
            });

        } catch (error) {
            return next(error);

        } finally {
            if (session) {
                await session.endSession();
            }
        }
    };

// =====================================
// LISTAR MOVIMENTAÇÕES
// =====================================

module.exports.getStockMovements =
    async (req, res, next) => {

        try {

            // Utilizar exclusivamente a
            // unidade autorizada pelo middleware.

            if (!req.store?._id) {
                return res.status(403).send({
                    message: "Unidade não autorizada"
                });
            }

            res.set(
                "Cache-Control",
                "no-store"
            );

            // =====================================
            // HISTÓRICO PAGINADO
            // =====================================

            if (req.query.page !== undefined) {

                const {
                    page,
                    limit = "25",
                    type,
                    storeProductId
                } = req.query;

                function validPositiveInteger(value) {
                    return (
                        typeof value === "string" &&
                        /^\d+$/.test(value) &&
                        Number.isSafeInteger(Number(value)) &&
                        Number(value) > 0
                    );
                }

                if (
                    !validPositiveInteger(page) ||
                    !validPositiveInteger(limit) ||
                    Number(limit) > 100 ||
                    Number(page) > 10000
                ) {
                    return res.status(400).send({
                        message: "Paginação inválida"
                    });
                }

                const historyPage = Number(page);
                const historyLimit = Number(limit);

                const filter = {
                    store: req.store._id
                };

                const historyTypes = [
                    "purchase",
                    "sale",
                    "loss",
                    "adjustment",
                    "return"
                ];

                if (type !== undefined && type !== "") {
                    if (!historyTypes.includes(type)) {
                        return res.status(400).send({
                            message: "Tipo de movimentação inválido"
                        });
                    }

                    filter.type = type;
                }

                if (
                    storeProductId !== undefined &&
                    storeProductId !== ""
                ) {
                    if (
                        typeof storeProductId !== "string" ||
                        !mongoose.isValidObjectId(storeProductId)
                    ) {
                        return res.status(400).send({
                            message: "Produto inválido"
                        });
                    }

                    filter.storeProduct = storeProductId;
                }

                const records = await StockMovement.find(filter)
                    .select(
                        "_id store storeProduct product " +
                        "type direction quantity stockBefore " +
                        "stockAfter reason employee order createdAt " +
                        "factoryOrder factoryReceivingRecord factoryCode"
                    )
                    .populate(
                        "product",
                        "name category"
                    )
                    .populate(
                        "employee",
                        "name"
                    )
                    .populate(
                        "order",
                        "_id channel status"
                    )
                    .sort({
                        createdAt: -1,
                        _id: -1
                    })
                    .skip(
                        (historyPage - 1) * historyLimit
                    )
                    .limit(historyLimit + 1)
                    .lean();

                return res.send({
                    storeId: String(req.store._id),

                    page: historyPage,

                    limit: historyLimit,

                    hasMore:
                        records.length > historyLimit,

                    items:

                        await enrichFactoryPurchaseHistory(

                            records.slice(
                                0,
                                historyLimit
                            ),

                            req.store._id
                        )
                });
            }

            // =====================================
            // CONSULTA LEGADA
            // =====================================

            const movements =
                await StockMovement.find({
                    store: req.store._id
                })
                    .populate(
                        "product",
                        "name category"
                    )
                    .populate(
                        "employee",
                        "name email"
                    )
                    .populate(
                        "order",
                        "_id channel status"
                    )
                    .sort({
                        createdAt: -1,
                        _id: -1
                    })
                    .lean();

            return res.send(movements);

        } catch (error) {
            return next(error);
        }
    };

// =====================================
// INVENTÁRIO FÍSICO DE MERCADORIAS
// =====================================

const MAX_INVENTORY_COUNT_ITEMS = 100;
const MAX_INVENTORY_REASON_LENGTH = 300;

// =====================================
// FUNÇÕES DE VALIDAÇÃO
// =====================================

function inventoryCountValidId(value) {
    return (
        typeof value === "string" &&
        /^[a-f0-9]{24}$/i.test(value)
    );
}

function inventoryCountValidQuantity(value) {
    return (
        Number.isSafeInteger(value) &&
        value >= 0
    );
}

function inventoryCountValidDate(value) {
    if (typeof value !== "string") {
        return false;
    }

    const date = new Date(value);

    return (
        Number.isFinite(date.getTime()) &&
        date.toISOString() === value
    );
}

function inventoryCountConflict(
    message,
    storeProductId
) {
    return Object.assign(
        new Error(message),
        {
            statusCode: 409,
            inventoryCountConflict: true,
            storeProductId
        }
    );
}

// =====================================
// NORMALIZAR CONTAGEM
// =====================================

function normalizeInventoryCount(items) {
    if (
        !Array.isArray(items) ||
        items.length === 0 ||
        items.length > MAX_INVENTORY_COUNT_ITEMS
    ) {
        throw Object.assign(
            new Error(
                "Informe entre 1 e 100 produtos por conferência."
            ),
            {
                statusCode: 400
            }
        );
    }

    const ids = new Set();

    return items.map(item => {

        if (
            !item ||
            !inventoryCountValidId(
                item.storeProductId
            ) ||

            !inventoryCountValidQuantity(
                item.expectedStock
            ) ||

            !inventoryCountValidQuantity(
                item.expectedReservedStock
            ) ||

            !inventoryCountValidQuantity(
                item.countedStock
            ) ||

            !inventoryCountValidDate(
                item.expectedUpdatedAt
            ) ||

            item.expectedReservedStock >
                item.expectedStock
        ) {
            throw Object.assign(
                new Error(
                    "Existem informações inválidas na conferência."
                ),
                {
                    statusCode: 400
                }
            );
        }

        const storeProductId =
            item.storeProductId.toLowerCase();

        if (ids.has(storeProductId)) {
            throw Object.assign(
                new Error(
                    "Um produto foi informado mais de uma vez."
                ),
                {
                    statusCode: 400
                }
            );
        }

        ids.add(storeProductId);

        return {
            storeProductId,

            expectedStock:
                item.expectedStock,

            expectedReservedStock:
                item.expectedReservedStock,

            expectedUpdatedAt:
                item.expectedUpdatedAt,

            countedStock:
                item.countedStock
        };
    });
}

// =====================================
// CONFERIR SALDOS ATUAIS
// =====================================

function validateInventoryCountRecord(
    item,
    record
) {
    if (!record) {
        throw inventoryCountConflict(
            "Produto não encontrado na unidade autorizada.",
            item.storeProductId
        );
    }

    const stock =
        record.stock;

    const reservedStock =
        record.reservedStock ?? 0;

    const updatedAt =
        record.updatedAt;

    if (
        !inventoryCountValidQuantity(stock) ||

        !inventoryCountValidQuantity(
            reservedStock
        ) ||

        reservedStock > stock ||

        !(updatedAt instanceof Date) ||

        !Number.isFinite(
            updatedAt.getTime()
        )
    ) {
        throw inventoryCountConflict(
            "O produto possui dados de estoque inconsistentes.",
            item.storeProductId
        );
    }

    // =====================================
    // PROTEGER CONTRA CONFERÊNCIA DESATUALIZADA
    // =====================================

    if (
        stock !== item.expectedStock ||

        reservedStock !==
            item.expectedReservedStock ||

        updatedAt.toISOString() !==
            item.expectedUpdatedAt
    ) {
        throw inventoryCountConflict(
            "O cadastro ou saldo do produto foi alterado durante a conferência. Atualize o estoque e confira novamente.",
            item.storeProductId
        );
    }

    // =====================================
    // PROTEGER PRODUTOS RESERVADOS
    // =====================================

    if (
        item.countedStock <
            reservedStock
    ) {
        throw inventoryCountConflict(
            "A quantidade contada é inferior ao estoque reservado.",
            item.storeProductId
        );
    }

    return {
        stock,

        reservedStock,

        difference:
            item.countedStock - stock
    };
}

// =====================================
// APLICAR INVENTÁRIO FÍSICO
// =====================================

module.exports.applyInventoryCount =
    async (req, res, next) => {

        let session = null;

        try {

            // =====================================
            // PERMISSÃO GERENCIAL
            // =====================================

            if (
                !req.store?._id ||
                req.currentUser?.role !== "owner"
            ) {
                return res.status(403).send({
                    message:
                        "Conferência exclusiva do proprietário"
                });
            }

            res.set(
                "Cache-Control",
                "no-store"
            );

            const {
                items,
                reason = ""
            } = req.body || {};

            if (
                typeof reason !== "string" ||
                reason.length >
                    MAX_INVENTORY_REASON_LENGTH
            ) {
                return res.status(400).send({
                    message:
                        "Motivo da conferência inválido"
                });
            }

            const normalizedItems =
                normalizeInventoryCount(items);

            const normalizedReason =
                reason.trim();

            const batchId =
                randomUUID();

            const movementReason =
                `Inventário físico [${batchId}]` +
                (
                    normalizedReason
                        ? `: ${normalizedReason}`
                        : ""
                );

            session =
                await mongoose.startSession();

            let result;

            // =====================================
            // TRANSAÇÃO DO INVENTÁRIO
            // =====================================

            await session.withTransaction(
                async () => {

                    const records =
                        await StoreProduct.find({
                            store: req.store._id,

                            _id: {
                                $in: normalizedItems.map(
                                    item =>
                                        item.storeProductId
                                )
                            }
                        })
                            .select(
                                "_id product store stock " +
                                "reservedStock updatedAt"
                            )
                            .session(session)
                            .lean();

                    const recordsById =
                        new Map(
                            records.map(record => [
                                String(record._id),
                                record
                            ])
                        );

                    // Validar todos os produtos
                    // antes de aplicar os ajustes.

                    const validatedItems =
                        normalizedItems.map(item => {

                            const record =
                                recordsById.get(
                                    item.storeProductId
                                );

                            const validation =
                                validateInventoryCountRecord(
                                    item,
                                    record
                                );

                            return {
                                ...item,

                                ...validation
                            };
                        });

                    // =====================================
                    // APLICAR DIFERENÇAS
                    // =====================================

                    const results = [];

                    for (const item of validatedItems) {

                        // Sem divergência:
                        // não modificar o estoque.

                        if (item.difference === 0) {

                            results.push({
                                storeProductId:
                                    item.storeProductId,

                                status:
                                    "unchanged",

                                stockBefore:
                                    item.stock,

                                stockAfter:
                                    item.stock,

                                countedStock:
                                    item.countedStock,

                                reservedStock:
                                    item.reservedStock,

                                difference: 0,

                                movementId: null
                            });

                            continue;
                        }

                        const direction =
                            item.difference > 0
                                ? "in"
                                : "out";

                        const quantity =
                            Math.abs(
                                item.difference
                            );

                        const movement =
                            await moveStock({
                                storeProductId:
                                    item.storeProductId,

                                type:
                                    "adjustment",

                                direction,

                                quantity,

                                reason:
                                    movementReason,

                                employee:
                                    req.currentUser._id,

                                session
                            });

                        // Verificar o resultado
                        // antes de confirmar a transação.

                        if (
                            movement.stockBefore !==
                                item.stock ||

                            movement.stockAfter !==
                                item.countedStock ||

                            !movement.movement?._id
                        ) {
                            throw inventoryCountConflict(
                                "Não foi possível conciliar o ajuste de estoque.",
                                item.storeProductId
                            );
                        }

                        results.push({
                            storeProductId:
                                item.storeProductId,

                            status:
                                "adjusted",

                            stockBefore:
                                movement.stockBefore,

                            stockAfter:
                                movement.stockAfter,

                            countedStock:
                                item.countedStock,

                            reservedStock:
                                item.reservedStock,

                            difference:
                                item.difference,

                            movementId:
                                String(
                                    movement.movement._id
                                )
                        });
                    }

                    // =====================================
                    // CONSOLIDAR RESULTADO
                    // =====================================

                    const adjusted =
                        results.filter(item =>
                            item.status === "adjusted"
                        );

                    const totalAdded =
                        adjusted.reduce(
                            (sum, item) =>
                                sum +
                                Math.max(
                                    item.difference,
                                    0
                                ),

                            0
                        );

                    const totalRemoved =
                        adjusted.reduce(
                            (sum, item) =>
                                sum +
                                Math.max(
                                    -item.difference,
                                    0
                                ),

                            0
                        );

                    if (
                        !inventoryCountValidQuantity(
                            totalAdded
                        ) ||

                        !inventoryCountValidQuantity(
                            totalRemoved
                        )
                    ) {
                        throw Object.assign(
                            new Error(
                                "Limite de cálculo do inventário excedido."
                            ),
                            {
                                statusCode: 400
                            }
                        );
                    }

                    result = {
                        batchId,

                        storeId:
                            String(req.store._id),

                        summary: {
                            countedProducts:
                                results.length,

                            adjustedProducts:
                                adjusted.length,

                            unchangedProducts:
                                results.length -
                                adjusted.length,

                            totalAdded,

                            totalRemoved
                        },

                        items:
                            results
                    };
                }
            );

            return res.status(200).send({
                message:
                    "Conferência concluída com sucesso",

                ...result,

                completedAt:
                    new Date().toISOString()
            });

        } catch (error) {

            if (
                error.inventoryCountConflict
            ) {
                return res.status(409).send({
                    message:
                        error.message,

                    code:
                        "INVENTORY_COUNT_CONFLICT",

                    storeProductId:
                        error.storeProductId
                });
            }

            if (error.statusCode === 400) {
                return res.status(400).send({
                    message:
                        error.message
                });
            }

            return next(error);

        } finally {
            if (session) {
                await session.endSession();
            }
        }
    };



async function enrichFactoryPurchaseHistory(
    records,
    storeId
) {

    const FactoryOrder =
        require("../models/factoryOrders");

    const Supplier =
        require("../models/suppliers");

    const orderIds = [

        ...new Set(

            records

                .filter(record =>

                    record.type === "purchase" &&

                    record.direction === "in" &&

                    record.factoryOrder

                )

                .map(record =>
                    String(record.factoryOrder)
                )
        )
    ];

    const orders = orderIds.length

        ? await FactoryOrder.find({

            _id: { $in: orderIds },

            store: storeId

        })
            .select("_id supplier")
            .lean()

        : [];

    const orderMap = new Map(

        orders.map(order => [
            String(order._id),
            order
        ])
    );

    const supplierIds = [

        ...new Set(

            orders

                .filter(order => order.supplier)

                .map(order =>
                    String(order.supplier)
                )
        )
    ];

    const suppliers = supplierIds.length

        ? await Supplier.find({

            _id: { $in: supplierIds },

            store: storeId

        })
            .select("_id name")
            .lean()

        : [];

    const supplierMap = new Map(

        suppliers.map(supplier => [
            String(supplier._id),
            supplier
        ])
    );

    return records.map(record => {

        const {

            factoryOrder,

            factoryReceivingRecord,

            factoryCode,

            ...movement

        } = record;

        if (movement.type !== "purchase") {

            return {

                ...movement,

                origin: movement.type,

                factoryPurchase: null
            };
        }

        if (!factoryOrder) {

            return {

                ...movement,

                origin: "manual_purchase",

                factoryPurchase: null
            };
        }

        const order =
            orderMap.get(String(factoryOrder));

        const supplier = order?.supplier

            ? supplierMap.get(
                String(order.supplier)
            )

            : null;

        return {

            ...movement,

            origin: "factory_purchase",

            factoryPurchase: {

                orderId:

                    order
                        ? String(order._id)
                        : null,

                orderNumber:

                    order

                        ? String(order._id)
                            .slice(-8)
                            .toUpperCase()

                        : null,

                supplierName:
                    supplier?.name || null,

                factoryCode:

                    order && factoryCode

                        ? String(factoryCode)

                        : null,

                receivingRecordId:

                    order && factoryReceivingRecord

                        ? String(factoryReceivingRecord)

                        : null,

                referenceAvailable:
                    Boolean(order)
            }
        };
    });
}


const StoreProduct = require("../models/storeProducts");

const {
    getAvailableStock
} = require("../utils/stock");

// =====================================
// CONSULTA DE PRODUTOS
// =====================================

function restrictCost(query, req) {
    if (req.currentUser?.role !== "owner") {
        query.select("-costPrice");
    }

    return query;
}

module.exports.getStoreProducts = async (req, res, next) => {
    try {
        const query = StoreProduct.find({
            store: req.store._id
        }).populate("product");

        const products = await restrictCost(query, req);

        res.set("Cache-Control", "no-store");

        return res.send(products);

    } catch (error) {
        return next(error);
    }
};

module.exports.getStoreProductById = async (req, res, next) => {
    try {
        const query = StoreProduct.findOne({
            _id: req.params.storeProductId,
            store: req.store._id
        }).populate("product");

        const product = await restrictCost(query, req);

        if (!product) {
            return res.status(404).send({
                message: "Produto da loja não encontrado"
            });
        }

        return res.send(product);

    } catch (error) {
        return next(error);
    }
};

// =====================================
// ATUALIZAÇÃO LEGADA
// =====================================

module.exports.updateStoreProduct = async (req, res, next) => {
    try {
        const body = req.body || {};

        if (req.currentUser?.role !== "owner") {
            return res.status(403).send({
                message: "Operação exclusiva do proprietário"
            });
        }

        const protectedFields = [
            "price",
            "costPrice",
            "minimumStock",
            "commercialModes",
            "promotionMode",
            "customPromotion"
        ];

        if (protectedFields.some(field =>
            Object.prototype.hasOwnProperty.call(body, field)
        )) {
            return res.status(409).send({
                message:
                    "Utilize o cadastro de produtos ou " +
                    "as configurações da categoria para " +
                    "alterar os valores comerciais."
            });
        }

        if (
            Object.prototype.hasOwnProperty.call(body, "stock") ||
            Object.prototype.hasOwnProperty.call(body, "reservedStock")
        ) {
            return res.status(409).send({
                message:
                    "Utilize o módulo de movimentações " +
                    "para alterar o estoque."
            });
        }

        const update = {};

        for (const field of [
            "available",
            "availableOnline"
        ]) {
            if (body[field] === undefined) continue;

            if (
                body[field] !== true &&
                body[field] !== false &&
                body[field] !== "true" &&
                body[field] !== "false"
            ) {
                return res.status(400).send({
                    message: "Disponibilidade inválida"
                });
            }

            update[field] =
                body[field] === true ||
                body[field] === "true";
        }

        if (Object.keys(update).length === 0) {
            return res.status(400).send({
                message: "Nenhuma alteração válida informada"
            });
        }

        const record = await StoreProduct.findOneAndUpdate(
            {
                _id: req.params.storeProductId,
                store: req.store._id
            },
            {
                $set: update
            },
            {
                new: true,
                runValidators: true
            }
        ).populate("product");

        if (!record) {
            return res.status(404).send({
                message: "Produto da loja não encontrado"
            });
        }

        return res.send(record);

    } catch (error) {
        return next(error);
    }
};

// =====================================
// CONFIGURAÇÕES DO INVENTÁRIO
// =====================================

const INVENTORY_STATUSES = [
    "normal",
    "low_stock",
    "fully_reserved",
    "out_of_stock",
    "review"
];

const INVENTORY_STATUS_PRIORITY = {
    review: 0,
    out_of_stock: 1,
    fully_reserved: 2,
    low_stock: 3,
    normal: 4
};

const inventoryCollator =
    new Intl.Collator("pt-BR", {
        sensitivity: "base",
        numeric: true
    });

// =====================================
// VALIDAÇÃO DE QUANTIDADES
// =====================================

function validInventoryQuantity(value) {
    return (
        Number.isSafeInteger(value) &&
        value >= 0
    );
}

// =====================================
// VALIDAÇÃO MONETÁRIA
// =====================================

function inventoryToCents(value) {
    if (
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        value < 0
    ) {
        return null;
    }

    const cents =
        Math.round(value * 100);

    if (
        !Number.isSafeInteger(cents) ||
        Math.abs(value * 100 - cents) >
            0.000001
    ) {
        return null;
    }

    return cents;
}

function inventoryMultiply(
    unitValue,
    quantity
) {
    if (
        !validInventoryQuantity(unitValue) ||
        !validInventoryQuantity(quantity)
    ) {
        return null;
    }

    const total =
        unitValue * quantity;

    return validInventoryQuantity(total)
        ? total
        : null;
}

function inventoryAdd(first, second) {
    const result =
        first + second;

    if (!validInventoryQuantity(result)) {
        throw Object.assign(
            new Error(
                "Limite de cálculo do estoque excedido"
            ),
            {
                statusCode: 503
            }
        );
    }

    return result;
}

// =====================================
// CLASSIFICAR ESTOQUE
// =====================================

function getInventoryStatus({
    stock,
    availableStock,
    minimumStock,
    issues
}) {
    if (issues.length > 0) {
        return "review";
    }

    if (stock === 0) {
        return "out_of_stock";
    }

    if (availableStock === 0) {
        return "fully_reserved";
    }

    if (availableStock <= minimumStock) {
        return "low_stock";
    }

    return "normal";
}

// =====================================
// NORMALIZAR PRODUTO DO INVENTÁRIO
// =====================================

function createInventoryItem(
    record,
    includeCosts
) {
    const product =
        record.product;

    const stock =
        record.stock;

    // Registros antigos sem reserva
    // são considerados sem estoque reservado.

    const reservedStock =
        record.reservedStock ?? 0;

    const minimumStock =
        record.minimumStock ?? 0;

    const issues = [];

    if (
        !product?._id ||
        typeof product.name !== "string" ||
        !product.name.trim()
    ) {
        issues.push(
            "product_not_found"
        );
    }

    if (
        !validInventoryQuantity(stock)
    ) {
        issues.push(
            "invalid_stock"
        );
    }

    if (
        !validInventoryQuantity(
            reservedStock
        )
    ) {
        issues.push(
            "invalid_reserved_stock"
        );
    }

    if (
        !validInventoryQuantity(
            minimumStock
        )
    ) {
        issues.push(
            "invalid_minimum_stock"
        );
    }

    if (
        validInventoryQuantity(stock) &&
        validInventoryQuantity(
            reservedStock
        ) &&
        reservedStock > stock
    ) {
        issues.push(
            "reserved_exceeds_stock"
        );
    }

    const quantitiesValid =
        validInventoryQuantity(stock) &&
        validInventoryQuantity(
            reservedStock
        ) &&
        reservedStock <= stock;

    const availableStock =
        quantitiesValid

            ? getAvailableStock({
                stock,
                reservedStock
            })

            : null;

    const status =
        getInventoryStatus({
            stock,
            availableStock,
            minimumStock,
            issues
        });

    const unitPriceInCents =
        inventoryToCents(
            record.price
        );

    const available =
        record.available === true &&
        product?.available !== false &&
        Boolean(product?._id);

    const availableOnline =
        available &&
        record.availableOnline === true;

    const replenishmentQuantity =
        status !== "review"

            ? Math.max(
                0,
                minimumStock -
                    availableStock
            )

            : null;

    const item = {
        storeProductId:
            String(record._id),

        productId:
            product?._id
                ? String(product._id)
                : null,

        name:
            product?.name ||
            "Produto não identificado",

        category:
            product?.category ||
            "Sem categoria",

        image:
            product?.image?.url ||
            null,

        stock:
            validInventoryQuantity(stock)
                ? stock
                : null,

        reservedStock:
            validInventoryQuantity(
                reservedStock
            )
                ? reservedStock
                : null,

        availableStock,

        minimumStock:
            validInventoryQuantity(
                minimumStock
            )
                ? minimumStock
                : null,

        replenishmentQuantity,

        available,

        availableOnline,

        status,

        issues,

        unitPriceInCents,

        retailValueInCents:
            quantitiesValid

                ? inventoryMultiply(
                    unitPriceInCents,
                    stock
                )

                : null,

        availableRetailValueInCents:
            quantitiesValid

                ? inventoryMultiply(
                    unitPriceInCents,
                    availableStock
                )

                : null,

        updatedAt:
            record.updatedAt || null
    };

    // =====================================
    // DADOS EXCLUSIVOS DO PROPRIETÁRIO
    // =====================================

    if (includeCosts) {
        const costInCents =
            inventoryToCents(
                record.costPrice
            );

        // Atualmente, custo zero pode
        // representar custo não cadastrado.

        const unitCostInCents =
            costInCents > 0
                ? costInCents
                : null;

        item.unitCostInCents =
            unitCostInCents;

        item.costKnown =
            unitCostInCents !== null;

        item.stockCostInCents =
            !quantitiesValid

                ? null

                : stock === 0
                    ? 0
                    : inventoryMultiply(
                        unitCostInCents,
                        stock
                    );

        item.availableCostInCents =
            !quantitiesValid

                ? null

                : availableStock === 0
                    ? 0
                    : inventoryMultiply(
                        unitCostInCents,
                        availableStock
                    );
    }

    return item;
}

// =====================================
// CONSOLIDAR INDICADORES DE ESTOQUE
// =====================================

function createInventorySummary(
    items,
    includeCosts
) {
    const summary = {
        totalProducts:
            items.length,

        activeProducts: 0,

        inactiveProducts: 0,

        onlineProducts: 0,

        totalStock: 0,

        totalReservedStock: 0,

        totalAvailableStock: 0,

        stockTotalsComplete: true,

        validStockProducts: 0,

        invalidStockProducts: 0,

        statuses:
            Object.fromEntries(
                INVENTORY_STATUSES.map(
                    status => [status, 0]
                )
            ),

        knownRetailValueInCents: 0,

        knownAvailableRetailValueInCents: 0,

        retailValueComplete: true
    };

    if (includeCosts) {
        Object.assign(summary, {
            knownCostValueInCents: 0,

            knownAvailableCostValueInCents: 0,

            productsWithUnknownCost: 0,

            unitsWithUnknownCost: 0,

            costValueComplete: true
        });
    }

    for (const item of items) {
        summary.statuses[item.status] += 1;

        if (item.available) {
            summary.activeProducts += 1;
        } else {
            summary.inactiveProducts += 1;
        }

        if (item.availableOnline) {
            summary.onlineProducts += 1;
        }

        // Não ocultar inconsistências
        // nem tratá-las como estoque zero.

        if (
            item.stock === null ||
            item.reservedStock === null ||
            item.availableStock === null
        ) {
            summary.invalidStockProducts += 1;

            summary.stockTotalsComplete =
                false;

        } else {
            summary.validStockProducts += 1;

            summary.totalStock =
                inventoryAdd(
                    summary.totalStock,
                    item.stock
                );

            summary.totalReservedStock =
                inventoryAdd(
                    summary.totalReservedStock,
                    item.reservedStock
                );

            summary.totalAvailableStock =
                inventoryAdd(
                    summary.totalAvailableStock,
                    item.availableStock
                );
        }

        // =====================================
        // VALOR POTENCIAL DE VENDA
        // =====================================

        if (
            item.retailValueInCents === null ||
            item.availableRetailValueInCents === null
        ) {
            summary.retailValueComplete =
                false;
        }

        if (
            item.retailValueInCents !== null
        ) {
            summary.knownRetailValueInCents =
                inventoryAdd(
                    summary.knownRetailValueInCents,
                    item.retailValueInCents
                );
        }

        if (
            item.availableRetailValueInCents !== null
        ) {
            summary.knownAvailableRetailValueInCents =
                inventoryAdd(
                    summary.knownAvailableRetailValueInCents,
                    item.availableRetailValueInCents
                );
        }

        // =====================================
        // VALOR DE CUSTO
        // =====================================

        if (includeCosts) {
            if (!item.costKnown) {
                summary.productsWithUnknownCost += 1;

                if (item.stock !== null) {
                    summary.unitsWithUnknownCost =
                        inventoryAdd(
                            summary.unitsWithUnknownCost,
                            item.stock
                        );
                }
            }

            if (
                item.stockCostInCents === null ||
                item.availableCostInCents === null
            ) {
                summary.costValueComplete =
                    false;
            }

            if (
                item.stockCostInCents !== null
            ) {
                summary.knownCostValueInCents =
                    inventoryAdd(
                        summary.knownCostValueInCents,
                        item.stockCostInCents
                    );
            }

            if (
                item.availableCostInCents !== null
            ) {
                summary.knownAvailableCostValueInCents =
                    inventoryAdd(
                        summary.knownAvailableCostValueInCents,
                        item.availableCostInCents
                    );
            }
        }
    }

    // =====================================
    // CONCILIAR TOTAIS
    // =====================================

    if (
        summary.totalStock !==
            summary.totalReservedStock +
            summary.totalAvailableStock
    ) {
        throw Object.assign(
            new Error(
                "Totais de estoque inconsistentes"
            ),
            {
                statusCode: 503
            }
        );
    }

    summary.knownTotalStock =
        summary.totalStock;

    summary.knownTotalReservedStock =
        summary.totalReservedStock;

    summary.knownTotalAvailableStock =
        summary.totalAvailableStock;

    if (!summary.stockTotalsComplete) {
        summary.totalStock = null;
        summary.totalReservedStock = null;
        summary.totalAvailableStock = null;
    }

    summary.retailValueInCents =
        summary.retailValueComplete

            ? summary.knownRetailValueInCents

            : null;

    summary.availableRetailValueInCents =
        summary.retailValueComplete

            ? summary.knownAvailableRetailValueInCents

            : null;

    if (includeCosts) {
        summary.costValueInCents =
            summary.costValueComplete

                ? summary.knownCostValueInCents

                : null;

        summary.availableCostValueInCents =
            summary.costValueComplete

                ? summary.knownAvailableCostValueInCents

                : null;
    }

    return summary;
}

// =====================================
// CONSULTA GERENCIAL DE ESTOQUE
// =====================================

module.exports.getInventoryReport =
    async (req, res, next) => {

        try {
            if (
                !req.store?._id ||
                !["owner", "employee"].includes(
                    req.currentUser?.role
                )
            ) {
                return res.status(403).send({
                    message:
                        "Unidade não autorizada"
                });
            }

            res.set(
                "Cache-Control",
                "no-store"
            );

            const includeCosts =
                req.currentUser.role ===
                "owner";

            const fields = [
                "_id",
                "store",
                "product",
                "stock",
                "reservedStock",
                "minimumStock",
                "price",
                "available",
                "availableOnline",
                "updatedAt"
            ];

            if (includeCosts) {
                fields.push(
                    "costPrice"
                );
            }

            // Consultar apenas a unidade
            // autorizada pelo middleware.

            const records =
                await StoreProduct.find({
                    store: req.store._id
                })
                    .select(fields.join(" "))
                    .populate({
                        path: "product",

                        select:
                            "name category image.url available"
                    })
                    .lean();

            const items =
                records.map(record =>
                    createInventoryItem(
                        record,
                        includeCosts
                    )
                );

            // Priorizar inconsistências,
            // falta de estoque e reposição.

            items.sort((first, second) => {
                const statusDifference =
                    INVENTORY_STATUS_PRIORITY[
                        first.status
                    ] -
                    INVENTORY_STATUS_PRIORITY[
                        second.status
                    ];

                if (statusDifference !== 0) {
                    return statusDifference;
                }

                return (
                    inventoryCollator.compare(
                        first.name,
                        second.name
                    ) ||

                    first.storeProductId.localeCompare(
                        second.storeProductId
                    )
                );
            });

            const summary =
                createInventorySummary(
                    items,
                    includeCosts
                );

            const categories =
                [...new Set(
                    items.map(item =>
                        item.category
                    )
                )].sort((first, second) =>
                    inventoryCollator.compare(
                        first,
                        second
                    )
                );

            return res.send({
                store: {
                    _id:
                        String(req.store._id),

                    name:
                        req.store.name
                },

                calculatedAt:
                    new Date(),

                valuationBasis:
                    "current_registered_unit_prices",

                permissions: {
                    viewCosts:
                        includeCosts,

                    manualMovements:
                        includeCosts
                },

                summary,

                categories,

                items
            });

        } catch (error) {
            return next(error);
        }
    };

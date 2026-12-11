const MAX_ITEMS = 2000;
const MAX_CRATES = 10000;

const RATE_SCALE = 1000000n;

function fail(message) {
    throw Object.assign(
        new Error(message),
        { statusCode: 400 }
    );
}

function safeInteger(value) {

    if (
        typeof value !== "bigint" ||
        value < 0n ||
        value > BigInt(Number.MAX_SAFE_INTEGER)
    ) {
        fail("Limite numérico do pedido excedido.");
    }

    return Number(value);
}

function validInteger(value, min = 0) {
    return (
        Number.isSafeInteger(value) &&
        value >= min
    );
}

// =====================================
// DESCONTOS
// =====================================

function scaledRate(rate) {

    if (
        typeof rate !== "number" ||
        !Number.isFinite(rate) ||
        rate < 0 ||
        rate > 1
    ) {
        fail("Desconto inválido.");
    }

    const scaled = Math.round(
        rate * Number(RATE_SCALE)
    );

    if (
        Math.abs(
            rate - scaled / Number(RATE_SCALE)
        ) > 0.000000001
    ) {
        fail("Precisão de desconto não suportada.");
    }

    return BigInt(scaled);
}

// =====================================
// INTERVALOS DA PLANILHA
// =====================================

function address(value) {

    const match =
        /^\$?([A-Z]{1,3})\$?([1-9]\d{0,6})$/i
            .exec(String(value || ""));

    if (!match) {
        fail("Referência de célula inválida.");
    }

    let column = 0;

    for (const char of match[1].toUpperCase()) {
        column =
            column * 26 +
            char.charCodeAt(0) - 64;
    }

    const row = Number(match[2]);

    if (column > 16384 || row > 1048576) {
        fail("Referência fora da planilha.");
    }

    return { column, row };
}

function insideRange(cell, range) {

    const point = address(cell);

    const endpoints =
        String(range).split(":");

    if (endpoints.length > 2) {
        fail("Intervalo inválido.");
    }

    const first = address(endpoints[0]);

    const last = address(
        endpoints[1] || endpoints[0]
    );

    return (
        point.column >=
            Math.min(first.column, last.column) &&

        point.column <=
            Math.max(first.column, last.column) &&

        point.row >=
            Math.min(first.row, last.row) &&

        point.row <=
            Math.max(first.row, last.row)
    );
}

function findDiscountGroup(product, groups) {

    const matched = groups.filter(group =>
        group.ranges.some(range =>
            insideRange(
                product.cells.price,
                range
            )
        )
    );

    if (matched.length !== 1) {
        fail(
            "Grupo de desconto inconsistente: " +
            product.factoryCode
        );
    }

    const group = matched[0];

    if (
        scaledRate(group.rate) !==
        scaledRate(product.discountRate)
    ) {
        fail(
            "Desconto inconsistente: " +
            product.factoryCode
        );
    }

    return group;
}

// =====================================
// CALCULAR PEDIDO
// =====================================

function calculateFactoryOrder(
    metadata,
    requestedItems
) {

    if (
        !Array.isArray(metadata?.products) ||
        !Array.isArray(metadata?.discounts?.groups)
    ) {
        fail("Modelo da fábrica inválido.");
    }

    if (
        !Array.isArray(requestedItems) ||
        requestedItems.length < 1 ||
        requestedItems.length > MAX_ITEMS
    ) {
        fail("Informe os produtos do pedido.");
    }

    const products = new Map();

    for (const product of metadata.products) {

        if (
            typeof product.factoryCode !== "string" ||
            !/^\d{1,20}$/.test(product.factoryCode) ||
            products.has(product.factoryCode)
        ) {
            fail("Código da fábrica inválido ou duplicado.");
        }

        products.set(
            product.factoryCode,
            product
        );
    }

    const groups =
        metadata.discounts.groups;

    const groupIds = new Set();

    for (const group of groups) {

        address(group.totalCell);

        scaledRate(group.rate);

        if (
            !Array.isArray(group.ranges) ||
            !group.ranges.length ||
            groupIds.has(group.totalCell)
        ) {
            fail("Grupo de desconto inválido.");
        }

        groupIds.add(group.totalCell);
    }

    const codes = new Set();

    const items = [];
    const calculatedGroups = new Map();

    // =====================================
    // VALIDAR PRODUTOS E QUANTIDADES
    // =====================================

    for (const requested of requestedItems) {

        if (
            !requested ||
            typeof requested !== "object" ||
            Array.isArray(requested) ||
            Object.keys(requested).some(key =>
                !["factoryCode", "crates"].includes(key)
            )
        ) {
            fail("Item do pedido inválido.");
        }

        const { factoryCode, crates } = requested;

        if (
            typeof factoryCode !== "string" ||
            !/^\d{1,20}$/.test(factoryCode) ||
            codes.has(factoryCode)
        ) {
            fail("Código inválido ou repetido.");
        }

        codes.add(factoryCode);

        if (
            !validInteger(crates, 1) ||
            crates > MAX_CRATES
        ) {
            fail(
                "Quantidade de engradados inválida: " +
                factoryCode
            );
        }

        const product = products.get(factoryCode);

        if (!product) {
            fail(
                "Produto não encontrado: " +
                factoryCode
            );
        }

        if (
            product.available !== true ||
            product.editable !== true ||
            product.soldOut !== false
        ) {
            fail(
                "Produto indisponível: " +
                product.description
            );
        }

        if (
            !validInteger(product.unitsPerCrate, 1) ||
            !validInteger(product.grossCratePriceInCents) ||
            typeof product.description !== "string" ||
            !product.description.trim()
        ) {
            fail("Dados comerciais inválidos.");
        }

        address(product.cells.quantity);

        const group = findDiscountGroup(
            product,
            groups
        );

        const gross =
            BigInt(crates) *
            BigInt(product.grossCratePriceInCents);

        const netNumerator =
            gross *
            (
                RATE_SCALE -
                scaledRate(group.rate)
            );

        const item = {
            factoryCode,

            description:
                product.description,

            crates,

            unitsPerCrate:
                product.unitsPerCrate,

            factoryUnits: safeInteger(
                BigInt(crates) *
                BigInt(product.unitsPerCrate)
            ),

            grossCratePriceInCents:
                product.grossCratePriceInCents,

            discountRate:
                product.discountRate,

            quantityCell:
                product.cells.quantity,

            discountGroupCell:
                group.totalCell,

            grossInCents:
                safeInteger(gross),

            discountInCents: 0,
            netInCents: 0
        };

        items.push(item);

        if (
            !calculatedGroups.has(
                group.totalCell
            )
        ) {
            calculatedGroups.set(
                group.totalCell,
                {
                    totalCell: group.totalCell,

                    discountRate: group.rate,

                    gross: 0n,

                    netNumerator: 0n,

                    lines: []
                }
            );
        }

        const calculated =
            calculatedGroups.get(
                group.totalCell
            );

        calculated.gross += gross;

        calculated.netNumerator +=
            netNumerator;

        calculated.lines.push({
            item,

            floorNet:
                netNumerator / RATE_SCALE,

            remainder:
                netNumerator % RATE_SCALE
        });
    }

    // =====================================
    // ARREDONDAR POR GRUPO DE DESCONTO
    // =====================================

    let grossTotal = 0n;
    let netTotal = 0n;

    const discountGroups = [];

    for (const group of calculatedGroups.values()) {

        const roundedNet =
            (
                group.netNumerator +
                RATE_SCALE / 2n
            ) / RATE_SCALE;

        const floorSum =
            group.lines.reduce(
                (sum, line) =>
                    sum + line.floorNet,
                0n
            );

        let remaining =
            roundedNet - floorSum;

        // Distribuir centavos residuais de forma
        // determinística entre os produtos.

        group.lines.sort((a, b) => {

            if (a.remainder !== b.remainder) {
                return a.remainder > b.remainder
                    ? -1
                    : 1;
            }

            return a.item.factoryCode.localeCompare(
                b.item.factoryCode
            );
        });

        for (const line of group.lines) {

            const extra =
                remaining > 0n ? 1n : 0n;

            remaining -= extra;

            const net =
                line.floorNet + extra;

            line.item.netInCents =
                safeInteger(net);

            line.item.discountInCents =
                line.item.grossInCents -
                line.item.netInCents;
        }

        grossTotal += group.gross;
        netTotal += roundedNet;

        discountGroups.push({
            totalCell: group.totalCell,

            discountRate: group.discountRate,

            grossInCents:
                safeInteger(group.gross),

            discountInCents:
                safeInteger(
                    group.gross - roundedNet
                ),

            netInCents:
                safeInteger(roundedNet)
        });
    }

    function sum(field) {
        return safeInteger(
            items.reduce(
                (total, item) =>
                    total + BigInt(item[field]),
                0n
            )
        );
    }

    return {
        items,

        discountGroups,

        totals: {
            distinctProducts:
                items.length,

            totalCrates:
                sum("crates"),

            totalFactoryUnits:
                sum("factoryUnits"),

            grossInCents:
                safeInteger(grossTotal),

            discountInCents:
                safeInteger(
                    grossTotal - netTotal
                ),

            netInCents:
                safeInteger(netTotal)
        }
    };
}

module.exports = {
    calculateFactoryOrder,
    MAX_ITEMS,
    MAX_CRATES
};


// =====================================
// SINCRONIZACAO DO CUSTO DA FABRICA
// =====================================

function factoryLinkedCostError(message) {

    return Object.assign(

        new Error(message),

        { statusCode: 409 }
    );
}

function calculateFactoryLinkedUnitCost(
    factoryProduct,
    stockUnitsPerCrate
) {

    const gross =
        factoryProduct?.grossCratePriceInCents;

    const discount =
        factoryProduct?.discountRate;

    if (

        !Number.isSafeInteger(gross) ||

        gross <= 0 ||

        typeof discount !== "number" ||

        !Number.isFinite(discount) ||

        discount < 0 ||

        discount >= 1 ||

        !Number.isSafeInteger(stockUnitsPerCrate) ||

        stockUnitsPerCrate < 1 ||

        stockUnitsPerCrate > 100000

    ) {

        throw factoryLinkedCostError(
            "Preço ou conversão inválida para calcular o custo."
        );
    }

    const scaledRate =
        Math.round(discount * 1000000);

    if (

        Math.abs(
            discount * 1000000 - scaledRate
        ) > 0.000001 ||

        scaledRate >= 1000000

    ) {

        throw factoryLinkedCostError(
            "Desconto inválido."
        );
    }

    // Operações inteiras para evitar
    // erros de arredondamento monetário.

    const numerator =

        BigInt(gross) *

        BigInt(1000000 - scaledRate);

    const denominator =

        1000000n *

        BigInt(stockUnitsPerCrate);

    const cents =

        (2n * numerator + denominator) /

        (2n * denominator);

    if (

        cents <= 0n ||

        cents > BigInt(Number.MAX_SAFE_INTEGER)

    ) {

        throw factoryLinkedCostError(
            "Custo unitário inválido."
        );
    }

    return Number(cents) / 100;
}

function normalizeFactoryCostDescription(value) {

    return String(value || "")

        .replace(/^\s*\(ESGOTADO\)\s*/i, "")

        .normalize("NFD")

        .replace(/[\u0300-\u036f]/g, "")

        .toLowerCase()

        .replace(/[^a-z0-9]+/g, " ")

        .trim();
}

// =====================================
// SINCRONIZAR PRODUTOS VINCULADOS
// =====================================

async function syncFactoryLinkedCosts({

    storeId,

    supplierId,

    templateId,

    targetId = null,

    session,

    apply = true

}) {

    const Mapping =
        require("../models/factoryProductMappings");

    const Template =
        require("../models/factoryTemplates");

    const StoreProduct =
        require("../models/storeProducts");

    if (!session?.inTransaction()) {

        throw factoryLinkedCostError(
            "A sincronização exige uma transação."
        );
    }

    const template = await Template.findOne({

        _id: templateId,

        store: storeId,

        supplier: supplierId

    })
        .select("metadata")
        .session(session)
        .lean();

    if (!Array.isArray(template?.metadata?.products)) {

        throw factoryLinkedCostError(
            "Catálogo da fábrica indisponível."
        );
    }

    const factoryProducts = new Map();

    for (const product of template.metadata.products) {

        const code = String(product.factoryCode);

        if (factoryProducts.has(code)) {

            throw factoryLinkedCostError(
                "Código duplicado no modelo da fábrica."
            );
        }

        factoryProducts.set(code, product);
    }

    const filter = {

        store: storeId,

        supplier: supplierId,

        active: true
    };

    if (targetId) {

        filter.storeProduct = targetId;
    }

    const mappings = await Mapping.find(filter)
        .session(session)
        .lean();

    const targets = [

        ...new Set(

            mappings.map(mapping =>
                String(mapping.storeProduct)
            )
        )
    ];

    const report = {

        eligible: 0,

        updated: 0,

        skipped: 0,

        items: []
    };

    for (const id of targets) {

        const activeMappings = await Mapping.find({

            store: storeId,

            storeProduct: id,

            active: true

        })
            .session(session)
            .lean();

        let issue = null;

        const costs = new Set();

        const productIds = new Set();

        const codes = [];

        for (const mapping of activeMappings) {

            codes.push(mapping.factoryCode);

            productIds.add(
                String(mapping.product)
            );

            if (

                String(mapping.supplier) !==
                    String(supplierId)

            ) {

                issue = "MULTIPLE_SUPPLIERS";

                break;
            }

            const factoryProduct = factoryProducts.get(

                String(mapping.factoryCode)
            );

            if (!factoryProduct) {

                issue = "CODE_REMOVED";

                break;
            }

            const currentDescription =

                normalizeFactoryCostDescription(
                    factoryProduct.description
                );

            if (

                !currentDescription ||

                currentDescription !==

                    normalizeFactoryCostDescription(
                        mapping.confirmedDescription
                    ) ||

                factoryProduct.unitsPerCrate !==
                    mapping.confirmedUnitsPerCrate

            ) {

                issue = "MAPPING_REVIEW_REQUIRED";

                break;
            }

            try {

                costs.add(

                    calculateFactoryLinkedUnitCost(

                        factoryProduct,

                        mapping.stockUnitsPerCrate
                    )
                );

            } catch {

                issue = "INVALID_COST";

                break;
            }
        }

        if (

            !issue &&

            (
                costs.size !== 1 ||
                productIds.size !== 1
            )

        ) {

            issue = "CONFLICTING_MAPPINGS";
        }

        const product = await StoreProduct.findOne({

            _id: id,

            store: storeId

        })
            .session(session)
            .lean();

        if (

            !product ||

            !productIds.has(
                String(product.product)
            )

        ) {

            issue = issue || "PRODUCT_NOT_FOUND";
        }

        if (issue) {

            report.skipped++;

            report.items.push({

                storeProductId: id,

                codes,

                issue,

                updated: false
            });

            continue;
        }

        const costPrice =
            [...costs][0];

        if (apply) {

            const fields = { costPrice };

            // Preservar as configurações comerciais
            // de preço de venda e estoque mínimo.

            if (product.commercialModes === null) {

                fields.commercialModes = {
                    costPrice: "individual"
                };

            } else {

                fields["commercialModes.costPrice"] =
                    "individual";
            }

            const updated = await StoreProduct.updateOne({

                _id: product._id,

                store: storeId,

                product: product.product

            }, {

                $set: fields,

                $inc: {
                    factoryCostSyncRevision: 1
                }

            }, {

                session,

                runValidators: true
            });

            if (updated.matchedCount !== 1) {

                throw factoryLinkedCostError(
                    "Produto alterado durante a sincronização."
                );
            }

            report.updated++;
        }

        report.eligible++;

        report.items.push({

            storeProductId: id,

            codes,

            previousCost:
                product.costPrice ?? null,

            newCost:
                costPrice,

            previousMode:
                product.commercialModes?.costPrice ||
                null,

            updated: apply,

            issue: null
        });
    }

    return report;
}

module.exports.calculateFactoryLinkedUnitCost =
    calculateFactoryLinkedUnitCost;

module.exports.syncFactoryLinkedCosts =
    syncFactoryLinkedCosts;


const { isLiveBusinessDatabase } = require("../../config/environment");

const { factoryRealEmailTestEnvironment } = require("../../utils/factoryOrders/emailPolicy");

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
        require("../../models/factoryOrders");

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
        factoryRealEmailTestEnvironment();

    const liveAllowed =
        mode === "live" && (
            factoryRealEmailTestEnvironment() ||
            isLiveBusinessDatabase(mongoose.connection)
        );


    if (!simulationAllowed && !liveAllowed) {

        throw factoryReceiptError(
            409,
            "Envio incompatível com o ambiente de recebimento."
        );
    }

    return order;
}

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

module.exports = {
    factoryReceiptError,
    validFactoryReceiptQuantity,
    findFactoryReceiptOrder,
    factoryReceiptOrderItems,
    projectFactoryReceiptStock,
    calculateFactoryReceipt
};


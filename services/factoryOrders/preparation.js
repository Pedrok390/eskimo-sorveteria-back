const FactoryTemplate = require("../../models/factoryTemplates");

const Mapping = require("../../models/factoryProductMappings");

const Supplier = require("../../models/suppliers");

const StoreProduct = require("../../models/storeProducts");

require("../../models/products");

const { calculateFactoryOrder } = require("../../utils/factoryOrderCalculator");

const { fail, normalizeDescription } = require("../../utils/factoryOrders/validation");

const { scope } = require("../../utils/factoryOrders/access");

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

module.exports = {
    getActiveTemplate,
    assertActiveTemplate,
    attachMappings,
    prepareOrder,
    mappingSummary
};


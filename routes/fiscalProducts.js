const router = require("express").Router({
    mergeParams: true
});

const FiscalProductSettings =
    require("../models/fiscalProductSettings");

const StoreProduct = require("../models/storeProducts");

require("../models/products");

const {
    normalizeConfig
} = require("../utils/fiscalProductSettings");

let indexPromise;

async function ensureIndexes() {
    if (!indexPromise) {
        indexPromise = FiscalProductSettings.createIndexes()
            .catch(error => {
                indexPromise = null;
                throw error;
            });
    }

    return indexPromise;
}

async function getCatalog(storeId) {
    const records = await StoreProduct.find({
        store: storeId
    })
        .select("_id product")
        .populate("product", "name category")
        .limit(1001)
        .lean();

    if (records.length > 1000) {
        throw Object.assign(
            new Error("Catalogo acima do limite desta versao."),
            { statusCode: 409 }
        );
    }

    return records
        .filter(record => record.product)
        .map(record => ({
            storeProductId: String(record._id),
            name: record.product.name,
            category: record.product.category || ""
        }))
        .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
}

function serialize(storeId, record, catalog) {
    return {
        storeId: String(storeId),
        revision: record?.revision ?? 0,
        profiles: record?.profiles || [],
        categoryRules: record?.categoryRules || [],
        productRules: record?.productRules || [],
        catalog,
        environment: "homologation",
        emissionEnabled: false
    };
}

function handleError(error, res, next) {
    if (error.code === 11000) {
        return res.status(409).json({
            message: "Configuracao alterada. Recarregue os dados."
        });
    }

    if ([400, 403, 409].includes(error.statusCode)) {
        return res.status(error.statusCode).json({
            message: error.message
        });
    }

    if (
        ["ValidationError", "CastError", "StrictModeError"]
            .includes(error.name)
    ) {
        return res.status(400).json({
            message: "Configuracao tributaria invalida."
        });
    }

    return next(error);
}

router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");

    if (
        req.currentUser?.role !== "owner" ||
        !req.currentUser?._id ||
        !req.store?._id
    ) {
        return res.status(403).json({
            message: "Operacao exclusiva do proprietario."
        });
    }

    next();
});

router.get("/", async (req, res, next) => {
    try {
        const storeId = req.store._id;

        const [record, catalog] = await Promise.all([
            FiscalProductSettings.findOne({
                store: storeId
            }).lean(),
            getCatalog(storeId)
        ]);

        return res.json(serialize(
            storeId,
            record,
            catalog
        ));
    } catch (error) {
        return handleError(error, res, next);
    }
});

router.put("/", async (req, res, next) => {
    try {
        const storeId = req.store._id;
        const actor = req.currentUser._id;

        const catalog = await getCatalog(storeId);

        const { revision, ...data } =
            normalizeConfig(req.body, catalog);

        await ensureIndexes();

        const record =
            await FiscalProductSettings.findOneAndUpdate(
                {
                    store: storeId,
                    revision
                },
                {
                    $set: {
                        ...data,
                        updatedBy: actor
                    },
                    $setOnInsert: {
                        store: storeId,
                        createdBy: actor
                    },
                    $inc: { revision: 1 }
                },
                {
                    upsert: revision === 0,
                    new: true,
                    runValidators: true,
                    setDefaultsOnInsert: false
                }
            ).lean();

        if (!record) {
            return res.status(409).json({
                message: "Configuracao alterada. Recarregue os dados."
            });
        }

        return res.json(serialize(
            storeId,
            record,
            catalog
        ));
    } catch (error) {
        return handleError(error, res, next);
    }
});

module.exports = router;

const router = require("express").Router();
const mongoose = require("mongoose");

const auth = require("../middlewares/auth");

const storeAccess = require(
    "../middlewares/cash/storeAccess"
);

const StoreProduct = require(
    "../models/storeProducts"
);

const {
    createStockMovement,
    getStockMovements,
    applyInventoryCount
} = require("../controllers/stockMovements");

// =====================================
// IDENTIFICAR UNIDADE DA CONSULTA
// =====================================

function identifyQueryStore(req, res, next) {
    const { storeId } = req.query;

    if (
        typeof storeId !== "string" ||
        !mongoose.isValidObjectId(storeId)
    ) {
        return res.status(400).send({
            message: "ID da unidade inválido"
        });
    }

    req.params.storeId = storeId;

    return next();
}

// =====================================
// IDENTIFICAR UNIDADE DO PRODUTO
// =====================================

async function identifyProductStore(
    req,
    res,
    next
) {
    try {
        const {
            storeProductId
        } = req.body || {};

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

        const record =
            await StoreProduct.findById(
                storeProductId
            )
                .select("store")
                .lean();

        if (!record) {
            return res.status(404).send({
                message: "Produto da unidade não encontrado"
            });
        }

        req.params.storeId =
            String(record.store);

        return next();

    } catch (error) {
        return next(error);
    }
}

// =====================================
// PERMISSÃO GERENCIAL
// =====================================

function requireStoreOwner(req, res, next) {
    if (req.currentUser?.role !== "owner") {
        return res.status(403).send({
            message:
                "Movimentação manual exclusiva do proprietário"
        });
    }

    return next();
}

// =====================================
// CONSULTAR MOVIMENTAÇÕES
// =====================================

router.get(
    "/",

    auth,

    identifyQueryStore,

    storeAccess,

    getStockMovements
);

// =====================================
// CRIAR MOVIMENTAÇÃO MANUAL
// =====================================

router.post(
    "/",

    auth,

    identifyProductStore,

    storeAccess,

    requireStoreOwner,

    createStockMovement
);

// =====================================
// CONFIRMAR INVENTÁRIO FÍSICO
// =====================================

router.post(
    "/store/:storeId/inventory-count",

    auth,

    storeAccess,

    requireStoreOwner,

    applyInventoryCount
);

module.exports = router;

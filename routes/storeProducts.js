
const router = require("express").Router();
const mongoose = require("mongoose");

const StoreProduct = require("../models/storeProducts");

const {
    getStoreProducts,
    getStoreProductById,
    updateStoreProduct,
    getInventoryReport
} = require("../controllers/storeProducts");

const auth = require("../middlewares/auth");

const storeAccess = require(
    "../middlewares/cash/storeAccess"
);

// =====================================
// IDENTIFICAR UNIDADE DO PRODUTO
// =====================================

async function identifyStore(req, res, next) {
    try {
        const { storeProductId } = req.params;

        if (!mongoose.isValidObjectId(storeProductId)) {
            return res.status(400).send({
                message: "ID do produto inválido"
            });
        }

        const record = await StoreProduct.findById(
            storeProductId
        )
            .select("store")
            .lean();

        if (!record) {
            return res.status(404).send({
                message: "Produto da loja não encontrado"
            });
        }

        req.params.storeId = String(record.store);

        return next();

    } catch (error) {
        return next(error);
    }
}

// =====================================
// PERMISSÃO DE PROPRIETÁRIO
// =====================================

function requireStoreOwner(req, res, next) {
    if (req.currentUser?.role !== "owner") {
        return res.status(403).send({
            message: "Operação exclusiva do proprietário"
        });
    }

    return next();
}

// =====================================
// LISTAR PRODUTOS DA UNIDADE
// =====================================

// =====================================
// CONSULTAR INVENTÁRIO DA UNIDADE
// =====================================

router.get(
    "/store/:storeId/inventory",
    auth,
    storeAccess,
    getInventoryReport
);

router.get(
    "/store/:storeId",
    auth,
    storeAccess,
    getStoreProducts
);

// =====================================
// CONSULTAR PRODUTO
// =====================================

router.get(
    "/:storeProductId",
    auth,
    identifyStore,
    storeAccess,
    getStoreProductById
);

// =====================================
// ATUALIZAR DISPONIBILIDADE
// =====================================

router.patch(
    "/:storeProductId",
    auth,
    identifyStore,
    storeAccess,
    requireStoreOwner,
    updateStoreProduct
);

module.exports = router;

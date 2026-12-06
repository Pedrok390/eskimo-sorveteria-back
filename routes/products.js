
const router = require("express").Router();

const auth = require("../middlewares/auth");
const owner = require("../middlewares/owner");
const upload = require("../middlewares/upload");

const storeAccess = require(
    "../middlewares/cash/storeAccess"
);

const {
    getProducts,
    getProductById,
    getManagementProducts,
    createProduct,
    updateProduct,
    updateAvailability,
    deleteProduct
} = require("../controllers/products");

// =====================================
// PERMISSÃO ADMINISTRATIVA
// =====================================

function requireStoreOwner(req, res, next) {

    if (req.currentUser?.role !== "owner") {

        return res.status(403).send({
            message:
                "Somente proprietários podem gerenciar produtos"
        });
    }

    return next();
}

// =====================================
// PRODUTOS DA UNIDADE - MANAGEMENT
// =====================================

router.get(
    "/management/store/:storeId",
    auth,
    storeAccess,
    getManagementProducts
);

// =====================================
// CONSULTAS PÚBLICAS
// =====================================

router.get(
    "/",
    getProducts
);

router.get(
    "/:productId",
    getProductById
);

// =====================================
// CADASTRAR PRODUTO
// =====================================

router.post(
    "/",
    auth,
    owner,
    upload.single("image"),
    storeAccess,
    requireStoreOwner,
    createProduct
);

// =====================================
// EDITAR PRODUTO
// =====================================

router.patch(
    "/:productId",
    auth,
    owner,
    upload.single("image"),
    storeAccess,
    requireStoreOwner,
    updateProduct
);

// =====================================
// ALTERAR DISPONIBILIDADE
// =====================================

router.patch(
    "/:productId/availability",
    auth,
    storeAccess,
    requireStoreOwner,
    updateAvailability
);

// =====================================
// EXCLUSÃO
// =====================================

router.delete(
    "/:productId",
    auth,
    owner,
    deleteProduct
);

module.exports = router;

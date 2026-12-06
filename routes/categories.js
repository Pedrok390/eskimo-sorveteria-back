
const router = require("express").Router();

const auth = require("../middlewares/auth");

const storeAccess = require(
    "../middlewares/cash/storeAccess"
);

const {
    getCategories,
    createCategory,
    importCategories,
    updateCategory
} = require("../controllers/categories");

const {
    getCommercial,
    updateCommercial
} = require("../controllers/categoryCommercial");

// =====================================
// PERMISSÃO ADMINISTRATIVA
// =====================================

function requireStoreOwner(req, res, next) {
    if (req.currentUser?.role !== "owner") {
        return res.status(403).json({
            message:
                "Somente proprietários podem gerenciar categorias"
        });
    }

    return next();
}

// =====================================
// LISTAR CATEGORIAS
// =====================================

router.get(
    "/store/:storeId",
    auth,
    storeAccess,
    getCategories
);

// =====================================
// IMPORTAR CATEGORIAS
// =====================================

router.post(
    "/store/:storeId/import",
    auth,
    storeAccess,
    requireStoreOwner,
    importCategories
);

// =====================================
// CADASTRAR CATEGORIA
// =====================================

router.post(
    "/store/:storeId",
    auth,
    storeAccess,
    requireStoreOwner,
    createCategory
);

// =====================================
// CONSULTAR CONFIGURAÇÃO COMERCIAL
// =====================================

router.get(
    "/store/:storeId/:storeCategoryId/commercial",
    auth,
    storeAccess,
    requireStoreOwner,
    getCommercial
);

// =====================================
// ATUALIZAR CONFIGURAÇÃO COMERCIAL
// =====================================

router.patch(
    "/store/:storeId/:storeCategoryId/commercial",
    auth,
    storeAccess,
    requireStoreOwner,
    updateCommercial
);

// =====================================
// EDITAR CATEGORIA E PROMOÇÕES
// =====================================

router.patch(
    "/store/:storeId/:storeCategoryId",
    auth,
    storeAccess,
    requireStoreOwner,
    updateCategory
);

module.exports = router;

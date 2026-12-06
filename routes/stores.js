
const router = require("express").Router();

const {

    getStores,

    getStoreById,

    createStore,

    getCashSettings,

    updateCashSettings,

    updateOnlineOrderSettings,

    getPublicPaymentMethods

} = require("../controllers/stores");

const {

    getStoreCatalog

} = require("../controllers/catalog");

const auth = require(
    "../middlewares/auth"
);

const storeAccess = require(
    "../middlewares/cash/storeAccess"
);

// =====================================
// PERMISSÃO ADMINISTRATIVA
// =====================================

function requireStoreOwner(
    req,
    res,
    next
) {

    if (req.currentUser?.role !== "owner") {

        return res.status(403).send({

            message:
                "Somente proprietários podem " +
                "alterar configurações da loja"

        });
    }

    return next();
}

// =====================================
// CATÁLOGO PÚBLICO
// =====================================

router.get(

    "/:storeId/catalog",

    getStoreCatalog

);

// =====================================
// PAGAMENTOS PÚBLICOS
// =====================================

router.get(

    "/:storeId/payment-methods",

    getPublicPaymentMethods

);

// =====================================
// LISTAR LOJAS AUTORIZADAS
// =====================================

router.get(

    "/",

    auth,

    getStores

);

// =====================================
// CADASTRAR LOJA
// =====================================

router.post(

    "/",

    auth,

    createStore

);

// =====================================
// CONSULTAR CONFIGURAÇÕES DE CAIXA
// =====================================

router.get(

    "/:storeId/cash-settings",

    auth,

    storeAccess,

    getCashSettings

);

// =====================================
// ATUALIZAR CONFIGURAÇÕES DE CAIXA
// =====================================

router.patch(

    "/:storeId/cash-settings",

    auth,

    storeAccess,

    requireStoreOwner,

    updateCashSettings

);

// =====================================
// CONFIGURAÇÕES ONLINE
// =====================================

router.patch(

    "/:storeId/online-settings",

    auth,

    storeAccess,

    requireStoreOwner,

    updateOnlineOrderSettings

);

// =====================================
// CONSULTAR LOJA
// =====================================

router.get(

    "/:storeId",

    auth,

    storeAccess,

    getStoreById

);

module.exports = router;

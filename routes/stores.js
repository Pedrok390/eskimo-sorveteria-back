const requireManagementOwner = require("../middlewares/requireManagementOwner");

const { isApprovalEnvironment } = require("../config/environment");

const router = require("express").Router();

const {

    getDeliverySettings,

    updateDeliverySettings

} = require("../controllers/deliverySettings");

const mongoose = require("mongoose");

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

const {

    getOnlineHours,

    updateOnlineHours,

    getPublicOnlineStatus

} = require("../controllers/onlineHours");

const {
    getFiscalSettings,
    updateFiscalSettings
} = require("../controllers/fiscalSettings");

const {
    getFiscalCertificate,
    saveFiscalCertificate
} = require("../controllers/fiscalCertificates");

const auth = require(
    "../middlewares/auth"
);

const storeAccess = require(
    "../middlewares/cash/storeAccess"
);

// =====================================
// PERMISSÃO ADMINISTRATIVA
// =====================================

function requireStoreOwner(req, res, next) {
    if (req.currentUser?.role !== "owner") {
        return res.status(403).json({
            message:
                "Somente proprietários podem " +
                "gerenciar configurações da loja"
        });
    }

    return next();
}

// =====================================
// PROTEGER AMBIENTE FISCAL DE TESTES
// =====================================

function requireFiscalTestEnvironment(req, res, next) {
    res.set("Cache-Control", "no-store");

    if (
        !isApprovalEnvironment(mongoose.connection, "FISCAL_CERTIFICATE_TEST_ENABLED")
    ) {
        return res.status(503).json({
            message:
                "Gerenciamento de certificados " +
                "indisponível neste ambiente."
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
    requireManagementOwner,
    createStore
);

// =====================================
// CONSULTAR CONFIGURAÇÕES DE CAIXA
// =====================================

router.get(

    "/:storeId/delivery-settings",

    auth,

    storeAccess,

    requireStoreOwner,

    getDeliverySettings
);

router.patch(

    "/:storeId/delivery-settings",

    auth,

    storeAccess,

    requireStoreOwner,

    updateDeliverySettings
);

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
// CONSULTAR CONFIGURAÇÕES FISCAIS
// =====================================

router.get(
    "/:storeId/fiscal-settings",

    auth,

    storeAccess,

    requireStoreOwner,

    getFiscalSettings
);

// =====================================
// ATUALIZAR CONFIGURAÇÕES FISCAIS
// =====================================

router.patch(
    "/:storeId/fiscal-settings",

    auth,

    storeAccess,

    requireStoreOwner,

    updateFiscalSettings
);

// =====================================
// CONSULTAR CERTIFICADO DIGITAL
// =====================================

router.get(
    "/:storeId/fiscal-certificate",

    auth,

    storeAccess,

    requireStoreOwner,

    requireFiscalTestEnvironment,

    getFiscalCertificate
);

// =====================================
// CADASTRAR OU SUBSTITUIR CERTIFICADO
// =====================================

router.put(
    "/:storeId/fiscal-certificate",

    auth,

    storeAccess,

    requireStoreOwner,

    requireFiscalTestEnvironment,

    saveFiscalCertificate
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

router.use(
    "/:storeId/fiscal-products",
    auth,
    storeAccess,
    requireStoreOwner,
    requireFiscalTestEnvironment,
    require("./fiscalProducts")
);

// =====================================
// VERIFICACOES FISCAIS
// =====================================

router.use(

    "/:storeId/fiscal-verification",

    auth,

    storeAccess,

    requireStoreOwner,

    requireFiscalTestEnvironment,

    require("./fiscalVerification")
);

// =====================================
// HORARIOS DA LOJA ONLINE
// =====================================

router.get(

    "/:storeId/online-status",

    getPublicOnlineStatus
);

router.get(

    "/:storeId/online-hours",

    auth,

    storeAccess,

    requireStoreOwner,

    getOnlineHours
);

router.put(

    "/:storeId/online-hours",

    auth,

    storeAccess,

    requireStoreOwner,

    updateOnlineHours
);

module.exports = router;

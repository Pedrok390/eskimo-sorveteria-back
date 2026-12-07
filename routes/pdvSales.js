
const router = require("express").Router();

const mongoose = require("mongoose");

const auth = require("../middlewares/auth");

const storeAccess = require(
    "../middlewares/cash/storeAccess"
);

const {
    createPdvSale,
    getPdvSaleByRequestId
} = require("../controllers/pdvSales");

const {
    getLastPdvReceipt
} = require("../controllers/pdvReceipts");

const {
    getSalesHistory,
    getSaleHistoryDetails
} = require("../controllers/pdvSalesHistory");

const {
    cancelPdvSale
} = require("../controllers/pdvSaleCancellations");

// =====================================
// PROTEGER AMBIENTE DE TESTES
// =====================================

function requireTestEnvironment(req, res, next) {

    if (
        process.env.PDV_TEST_ENABLED !== "true" ||
        mongoose.connection.name !==
            "eskimo_approval_test"
    ) {
        return res.status(503).json({
            message:
                "Operações PDV indisponíveis neste ambiente."
        });
    }

    return next();
}

// =====================================
// PERMISSÕES OPERACIONAIS
// =====================================

function requireOperator(req, res, next) {

    if (
        !["owner", "employee"].includes(
            req.currentUser?.role
        )
    ) {
        return res.status(403).json({
            message:
                "Usuário sem permissão para cancelar vendas."
        });
    }

    return next();
}

// =====================================
// REGISTRAR VENDA
// =====================================

router.post(
    "/",

    requireTestEnvironment,

    auth,

    storeAccess,

    createPdvSale
);

// =====================================
// HISTÓRICO DE VENDAS
// =====================================

router.get(
    "/store/:storeId/history",

    requireTestEnvironment,

    auth,

    storeAccess,

    getSalesHistory
);

// =====================================
// DETALHES DA VENDA
// =====================================

router.get(
    "/store/:storeId/history/:orderId",

    requireTestEnvironment,

    auth,

    storeAccess,

    getSaleHistoryDetails
);

// =====================================
// CANCELAR VENDA
// =====================================

router.post(
    "/store/:storeId/history/:orderId/cancel",

    requireTestEnvironment,

    auth,

    storeAccess,

    requireOperator,

    cancelPdvSale
);

// =====================================
// COMPROVANTE DA ÚLTIMA COMPRA
// =====================================

router.get(
    "/store/:storeId/register/:cashRegisterId/session/:cashSessionId/last",

    requireTestEnvironment,

    auth,

    storeAccess,

    getLastPdvReceipt
);

// =====================================
// RECUPERAR RESULTADO DE VENDA
// =====================================

router.get(
    "/store/:storeId/:requestId",

    requireTestEnvironment,

    auth,

    storeAccess,

    getPdvSaleByRequestId
);

module.exports = router;

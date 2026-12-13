const { isApprovalEnvironment } = require("../config/environment");


const router = require("express").Router();

const mongoose = require("mongoose");

const auth = require("../middlewares/auth");

const storeAccess = require(
    "../middlewares/cash/storeAccess"
);

const {
    createPdvSale,
    getPdvSaleByRequestId,
    recoverPdvFiscalPreview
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

const {
    getSalesSummary,
    getSalesReport
} = require("../controllers/pdvSalesSummary");

// =====================================
// PROTEGER AMBIENTE DE TESTES
// =====================================

function requireTestEnvironment(req, res, next) {
    if (
        !isApprovalEnvironment(mongoose.connection, "PDV_TEST_ENABLED")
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
// PERMISSÕES GERENCIAIS
// =====================================

function requireOwner(req, res, next) {
    if (req.currentUser?.role !== "owner") {
        return res.status(403).json({
            message:
                "Usuário sem permissão para acessar relatórios gerenciais."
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
// INDICADORES FINANCEIROS DIÁRIOS
// =====================================

router.get(
    "/store/:storeId/summary",

    requireTestEnvironment,

    auth,

    storeAccess,

    getSalesSummary
);

// =====================================
// RELATÓRIO GERENCIAL
// =====================================

// Acesso exclusivo do proprietário.
//
// Permite relatórios anuais,
// períodos personalizados,
// agrupamento mensal e diário.
//
// O controller também verifica o vínculo
// atual do proprietário com a unidade.

router.get(
    "/store/:storeId/report",

    requireTestEnvironment,

    auth,

    storeAccess,

    requireOwner,

    getSalesReport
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

// Manter esta rota depois das rotas
// específicas para evitar conflitos.

router.post(

    "/store/:storeId/:requestId/fiscal-preview",

    requireTestEnvironment,

    auth,

    storeAccess,

    requireOperator,

    recoverPdvFiscalPreview
);

router.get(
    "/store/:storeId/:requestId",

    requireTestEnvironment,

    auth,

    storeAccess,

    getPdvSaleByRequestId
);

// =====================================
// EXPORTAR ROTAS
// =====================================

module.exports = router;

const { isApprovalEnvironment } = require("../../config/environment");


const express = require("express");
const mongoose = require("mongoose");

const router = express.Router();

// =====================================
// MIDDLEWARES
// =====================================

const auth = require(
    "../../middlewares/auth"
);

const storeAccess = require(
    "../../middlewares/cash/storeAccess"
);

const cashRegisterAccess = require(
    "../../middlewares/cash/cashRegisterAccess"
);

// =====================================
// CONTROLLERS
// =====================================

const {
    getRegisterState,
    getOpeningPreview,
    openCashSession
} = require("../../controllers/cash/cashSessions");

const {
    getCashMovements,
    createCashMovement
} = require("../../controllers/cash/cashMovements");

// Controller unificado de fechamento.

const {
    getClosingPreview,
    closeCashSession,
    getCashClosing,

    getGroupClosingPreview,
    closeCashGroup,
    getCashGroupClosing
} = require("../../controllers/cash/cashClosing");

const {
    getClosingHistory,
    getClosingDetails
} = require("../../controllers/cash/cashClosingHistory");

// =====================================
// PROTEGER AMBIENTE DE TESTES
// =====================================

function requireTestEnvironment(req, res, next) {
    if (
        !isApprovalEnvironment(mongoose.connection, "PDV_TEST_ENABLED")
    ) {
        return res.status(503).json({
            message:
                "Operações indisponíveis neste ambiente."
        });
    }

    return next();
}

// =====================================
// ABERTURA E ESTADO DO CAIXA
// =====================================

router.get(
    "/registers/:cashRegisterId/state",
    auth,
    cashRegisterAccess,
    getRegisterState
);

router.get(
    "/registers/:cashRegisterId/opening-preview",
    auth,
    cashRegisterAccess,
    getOpeningPreview
);

router.post(
    "/sessions/open",
    auth,
    cashRegisterAccess,
    openCashSession
);

// =====================================
// SANGRIAS E SUPRIMENTOS
// =====================================

router.get(
    "/registers/:cashRegisterId/sessions/:cashSessionId/movements",
    requireTestEnvironment,
    auth,
    cashRegisterAccess,
    getCashMovements
);

router.post(
    "/registers/:cashRegisterId/sessions/:cashSessionId/movements",
    requireTestEnvironment,
    auth,
    cashRegisterAccess,
    createCashMovement
);

// =====================================
// FECHAMENTO INDIVIDUAL
// =====================================

router.get(
    "/registers/:cashRegisterId/sessions/:cashSessionId/closing-preview",
    requireTestEnvironment,
    auth,
    cashRegisterAccess,
    getClosingPreview
);

router.post(
    "/registers/:cashRegisterId/sessions/:cashSessionId/close",
    requireTestEnvironment,
    auth,
    cashRegisterAccess,
    closeCashSession
);

router.get(
    "/registers/:cashRegisterId/sessions/:cashSessionId/closing",
    requireTestEnvironment,
    auth,
    cashRegisterAccess,
    getCashClosing
);

// =====================================
// FECHAMENTO EM GRUPO
// =====================================

router.get(
    "/stores/:storeId/group-closing-preview",
    requireTestEnvironment,
    auth,
    storeAccess,
    getGroupClosingPreview
);

router.post(
    "/stores/:storeId/group-closings",
    requireTestEnvironment,
    auth,
    storeAccess,
    closeCashGroup
);

router.get(
    "/stores/:storeId/group-closings/:requestId",
    requireTestEnvironment,
    auth,
    storeAccess,
    getCashGroupClosing
);

// =====================================
// HISTÓRICO DE FECHAMENTOS
// =====================================

router.get(
    "/stores/:storeId/closings",
    requireTestEnvironment,
    auth,
    storeAccess,
    getClosingHistory
);

router.get(
    "/stores/:storeId/closings/:closingId",
    requireTestEnvironment,
    auth,
    storeAccess,
    getClosingDetails
);

module.exports = router;

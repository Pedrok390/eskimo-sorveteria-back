const express = require("express");
const router = express.Router();

const auth = require("../../middlewares/auth");

const cashRegisterAccess = require(
    "../../middlewares/cash/cashRegisterAccess"
);

const {
    getRegisterState,
    getOpeningPreview,
    openCashSession
} = require("../../controllers/cash/cashSessions");

// =====================================
// CONSULTAR ESTADO DO CAIXA
// =====================================

router.get(
    "/registers/:cashRegisterId/state",
    auth,
    cashRegisterAccess,
    getRegisterState
);

// =====================================
// CONSULTAR SUGESTÃO DE ABERTURA
// =====================================

router.get(
    "/registers/:cashRegisterId/opening-preview",
    auth,
    cashRegisterAccess,
    getOpeningPreview
);

// =====================================
// ABRIR SESSÃO DE CAIXA
// =====================================

router.post(
    "/sessions/open",
    auth,
    cashRegisterAccess,
    openCashSession
);

module.exports = router;
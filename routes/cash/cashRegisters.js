const router = require("express").Router();

const auth = require("../../middlewares/auth");

const storeAccess = require(
    "../../middlewares/cash/storeAccess"
);

const cashRegisterAccess = require(
    "../../middlewares/cash/cashRegisterAccess"
);

const {
    createCashRegister,
    listCashRegisters,
    getCashRegisterSettings,
    updateCashRegisterSettings,
    deleteCashRegister
} = require("../../controllers/cash/cashRegister");

// =====================================
// PERMISSÃO DE PROPRIETÁRIO
// =====================================

function requireOwner(req, res, next) {
    if (req.currentUser?.role !== "owner") {
        return res.status(403).json({
            message: "Operação exclusiva do proprietário"
        });
    }

    return next();
}

// =====================================
// CADASTRAR CAIXA
// =====================================

router.post(
    "/",
    auth,
    createCashRegister
);

// =====================================
// LISTAR CAIXAS
// =====================================

router.get(
    "/store/:storeId",
    auth,
    storeAccess,
    listCashRegisters
);

// =====================================
// CONSULTAR CONFIGURAÇÕES
// =====================================

router.get(
    "/:cashRegisterId/settings",
    auth,
    cashRegisterAccess,
    requireOwner,
    getCashRegisterSettings
);

// =====================================
// ATUALIZAR CONFIGURAÇÕES
// =====================================

router.patch(
    "/:cashRegisterId/settings",
    auth,
    cashRegisterAccess,
    requireOwner,
    updateCashRegisterSettings
);

// =====================================
// EXCLUIR CAIXA
// =====================================

router.delete(
    "/:cashRegisterId",
    auth,
    cashRegisterAccess,
    requireOwner,
    deleteCashRegister
);

module.exports = router;
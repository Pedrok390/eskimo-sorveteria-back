
const router = require("express").Router();

const auth = require("../middlewares/auth");

const storeAccess = require(
    "../middlewares/cash/storeAccess"
);

const {

    getPaymentTerminals,

    createPaymentTerminal,

    updatePaymentTerminal

} = require("../controllers/paymentTerminals");

// =====================================
// PERMISSÃO ADMINISTRATIVA
// =====================================

function requireStoreOwner(req, res, next) {

    if (req.currentUser?.role !== "owner") {

        return res.status(403).send({
            message:
                "Apenas proprietários podem " +
                "gerenciar maquininhas"
        });
    }

    return next();
}

// =====================================
// LISTAR
// =====================================

router.get(
    "/:storeId",
    auth,
    storeAccess,
    getPaymentTerminals
);

// =====================================
// CADASTRAR
// =====================================

router.post(
    "/:storeId",
    auth,
    storeAccess,
    requireStoreOwner,
    createPaymentTerminal
);

// =====================================
// EDITAR / DESATIVAR
// =====================================

router.patch(
    "/:storeId/:terminalId",
    auth,
    storeAccess,
    requireStoreOwner,
    updatePaymentTerminal
);

module.exports = router;

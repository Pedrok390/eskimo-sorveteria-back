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

// =====================================
// PROTEGER AMBIENTE DE TESTES
// =====================================

function requireTestEnvironment(req, res, next) {
    if (
        process.env.PDV_TEST_ENABLED !== "true" ||
        mongoose.connection.name !== "eskimo_approval_test"
    ) {
        return res.status(503).json({
            message: "Registro de vendas PDV indisponível neste ambiente"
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
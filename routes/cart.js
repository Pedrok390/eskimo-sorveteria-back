
const router = require("express").Router();

const {
    calculateCart,
    calculateOnlineCartPreview
} = require("../controllers/cart");

const auth = require("../middlewares/auth");

// Cálculo do PDV: exige login de funcionário
router.post(
    "/store/calculate",
    auth,
    (req, res, next) => {
        req.body.channel = "store";
        next();
    },
    calculateCart
);

// Simulação pública do carrinho online
router.post(
    "/online/calculate",
    calculateOnlineCartPreview
);

module.exports = router;

const router = require("express").Router();

const {
    handleMercadoPagoWebhook
} = require(
    "../controllers/mercadoPagoWebhook"
);

router.post(
    "/",
    handleMercadoPagoWebhook
);

module.exports = router;
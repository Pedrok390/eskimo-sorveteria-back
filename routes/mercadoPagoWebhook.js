
const router = require("express").Router();

const {
    handleMercadoPagoWebhook
} = require(
    "../controllers/mercadoPagoWebhook"
);

const {
    handleMercadoPagoWebhookV2
} = require(
    "../controllers/mercadoPagoWebhookV2"
);

// CHECKOUT ANTIGO

router.post(

    "/",

    handleMercadoPagoWebhook

);

// NOVA ARQUITETURA

router.post(

    "/v2",

    handleMercadoPagoWebhookV2

);

module.exports = router;

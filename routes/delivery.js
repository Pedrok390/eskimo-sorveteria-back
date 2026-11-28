
const router = require("express").Router();

const customerAuth = require("../middlewares/customerAuth");
const { quoteDelivery } = require("../controllers/delivery");

router.post(
    "/quote",
    customerAuth,
    quoteDelivery
);

module.exports = router;

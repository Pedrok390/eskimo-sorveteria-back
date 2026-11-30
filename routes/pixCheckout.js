
const router = require("express").Router();

const { rateLimit } = require("express-rate-limit");

const customerAuth =
    require("../middlewares/customerAuth");

const {
    createPixCheckout,
    getPixCheckout,
    getPixCheckoutByRequestId
} = require("../controllers/pixCheckout");

const pixLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 5,
    standardHeaders: "draft-7",
    legacyHeaders: false,

    keyGenerator: (req) =>
        `customer:${req.client._id.toString()}`
});

router.post(
    "/",
    customerAuth,
    pixLimiter,
    createPixCheckout
);

router.get(
    "/request/:requestId",
    customerAuth,
    getPixCheckoutByRequestId
);

router.get(
    "/:checkoutId",
    customerAuth,
    getPixCheckout
);

module.exports = router;

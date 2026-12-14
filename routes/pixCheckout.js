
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



const pixReadLimiter = rateLimit({

    windowMs: 60 * 1000,

    limit: 60,

    standardHeaders: "draft-7",

    legacyHeaders: false,

    keyGenerator: req =>
        "customer:" + String(req.client._id),

    message: {
        code: "PIX_READ_RATE_LIMIT",
        message:
            "Muitas consultas de pagamento. Aguarde alguns instantes."
    }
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
    pixReadLimiter,
    getPixCheckoutByRequestId
);

router.get(
    "/:checkoutId",
    customerAuth,
    pixReadLimiter,
    getPixCheckout
);

module.exports = router;

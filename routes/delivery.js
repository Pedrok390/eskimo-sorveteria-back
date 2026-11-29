
const router = require("express").Router();
const { rateLimit } = require("express-rate-limit");

const customerAuth = require("../middlewares/customerAuth");
const { quoteDelivery } = require("../controllers/delivery");

const quoteLimiter = rateLimit({
    windowMs: 60 * 1000,

    limit: 10,

    standardHeaders: "draft-7",

    legacyHeaders: false,

    // Cada cliente autenticado possui
    // seu próprio limite.
    keyGenerator: (req) => {
        return `customer:${req.client._id.toString()}`;
    },

    // Executado quando o limite é atingido.
    handler: (req, res) => {
        const resetTime = req.rateLimit?.resetTime;

        const retryAfterSeconds =
            resetTime instanceof Date
                ? Math.max(
                    1,
                    Math.ceil(
                        (resetTime.getTime() - Date.now()) / 1000
                    )
                )
                : 60;

        res.set(
            "Retry-After",
            String(retryAfterSeconds)
        );

        return res.status(429).send({
            message:
                "Muitas consultas de frete em pouco tempo. " +
                "O sistema tentará novamente automaticamente.",

            retryAfterSeconds
        });
    }
});

router.post(
    "/quote",
    customerAuth,
    quoteLimiter,
    quoteDelivery
);

module.exports = router;

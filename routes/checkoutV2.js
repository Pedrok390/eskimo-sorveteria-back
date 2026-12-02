
const router =
    require("express").Router();

const {
    rateLimit
} = require("express-rate-limit");

const customerAuth =
    require("../middlewares/customerAuth");

const checkoutV2Access =
    require("../middlewares/checkoutV2Access");

const {

    createCheckoutV2,

    getCheckoutV2,

    getCheckoutV2ByRequestId,

    refreshCheckoutV2,

    cancelCheckoutV2

} = require("../controllers/checkoutV2");

// =====================================
// LIMITES DE REQUISIÇÕES
// =====================================

const createLimiter = rateLimit({

    windowMs: 60 * 1000,

    limit: 5,

    standardHeaders: "draft-7",

    legacyHeaders: false,

    keyGenerator: (req) =>
        `customer:${req.client._id}`

});

const refreshLimiter = rateLimit({

    windowMs: 60 * 1000,

    limit: 3,

    standardHeaders: "draft-7",

    legacyHeaders: false,

    keyGenerator: (req) =>
        `customer:${req.client._id}`

});

const readLimiter = rateLimit({

    windowMs: 60 * 1000,

    limit: 30,

    standardHeaders: "draft-7",

    legacyHeaders: false,

    keyGenerator: (req) =>
        `customer:${req.client._id}`

});

const cancelLimiter = rateLimit({

    windowMs: 60 * 1000,

    limit: 3,

    standardHeaders: "draft-7",

    legacyHeaders: false,

    keyGenerator: (req) =>
        `customer:${req.client._id}`

});

// =====================================
// AUTENTICAÇÃO
// =====================================

router.use(

    customerAuth,

    checkoutV2Access

);

// =====================================
// ROTAS
// =====================================

router.post(

    "/",

    createLimiter,

    createCheckoutV2

);

router.get(

    "/request/:requestId",

    readLimiter,

    getCheckoutV2ByRequestId

);

router.get(

    "/:checkoutId",

    readLimiter,

    getCheckoutV2

);

router.post(

    "/:checkoutId/refresh",

    refreshLimiter,

    refreshCheckoutV2

);

router.post(

    "/:checkoutId/cancel",

    cancelLimiter,

    cancelCheckoutV2

);

module.exports = router;

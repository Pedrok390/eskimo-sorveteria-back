
const router = require("express").Router();

const {
    rateLimit
} = require("express-rate-limit");

const auth = require("../middlewares/auth");

const customerAuth = require(
    "../middlewares/customerAuth"
);

const {
    createOrder,
    getOrders,
    getOrderById,
    updateOrderStatus,
    cancelOrder
} = require("../controllers/orders");

const {
    getCustomerOrderHistory,
    getOnlineManagementOrders,
    prepareOnlineOrder,
    requestOnlineDelivery,
    refreshOnlineDelivery,
    recoverOnlineDelivery
} = require("../controllers/onlineOrders");

// =====================================
// LIMITAR OPERAÇÕES EXTERNAS
// =====================================

const deliveryLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 10,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    keyGenerator: req =>
        `employee:${req.user._id}`,
    message: {
        message:
            "Muitas solicitações. Aguarde antes de tentar novamente."
    }
});

// =====================================
// PEDIDOS ONLINE - ROTA ANTIGA
// =====================================

router.post(
    "/online",
    customerAuth,
    (req, res) => {
        return res.status(503).send({
            message:
                "A finalização de pedidos online está " +
                "temporariamente indisponível durante " +
                "a integração do pagamento Pix."
        });
    }
);

// =====================================
// HISTÓRICO DO CLIENTE
// =====================================

router.get(
    "/my",
    customerAuth,
    getCustomerOrderHistory
);

// =====================================
// MANAGEMENT
// =====================================

router.get(
    "/online/management",
    auth,
    getOnlineManagementOrders
);

router.get(
    "/online/management/:orderId/delivery/ifood",
    auth,
    deliveryLimiter,
    require("../controllers/onlineOrders")
        .getIfoodManagementStatus
);

router.patch(
    "/online/management/:orderId/prepare",
    auth,
    prepareOnlineOrder
);

// =====================================
// ENTREGAS
// =====================================

router.post(
    "/online/management/:orderId/delivery",
    auth,
    deliveryLimiter,
    requestOnlineDelivery
);

router.post(
    "/online/management/:orderId/delivery/refresh",
    auth,
    deliveryLimiter,
    refreshOnlineDelivery
);

router.post(
    "/online/management/:orderId/delivery/recover",
    auth,
    deliveryLimiter,
    recoverOnlineDelivery
);

// =====================================
// PDV
// =====================================

router.post(
    "/store",
    auth,
    (req, res, next) => {
        req.body.channel = "store";
        next();
    },
    createOrder
);

// =====================================
// SISTEMA ANTIGO
// =====================================

router.get(
    "/",
    auth,
    getOrders
);

router.get(
    "/:orderId",
    auth,
    getOrderById
);

router.patch(
    "/:orderId/status",
    auth,
    updateOrderStatus
);

router.patch(
    "/:orderId/cancel",
    auth,
    cancelOrder
);

const lalamoveControllers =
    require("../controllers/onlineOrders");

router.get(

    "/online/management/:orderId/delivery/lalamove",

    auth,

    deliveryLimiter,

    lalamoveControllers.getLalamoveManagementDelivery
);

router.post(

    "/online/management/:orderId/delivery/lalamove",

    auth,

    deliveryLimiter,

    lalamoveControllers.requestLalamoveManagementDelivery
);

router.post(

    "/online/management/:orderId/delivery/lalamove/refresh",

    auth,

    deliveryLimiter,

    lalamoveControllers.refreshLalamoveManagementDelivery
);

router.post(

    "/online/management/:orderId/delivery/lalamove/cancel",

    auth,

    deliveryLimiter,

    lalamoveControllers.cancelLalamoveManagementDelivery
);

module.exports = router;


const router = require("express").Router();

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

    prepareOnlineOrder

} = require("../controllers/onlineOrders");

// =====================================
// PEDIDOS DO SITE - ROTA ANTIGA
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
// PEDIDOS ONLINE - MANAGEMENT
// =====================================

router.get(

    "/online/management",

    auth,

    getOnlineManagementOrders

);

router.patch(

    "/online/management/:orderId/prepare",

    auth,

    prepareOnlineOrder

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
// ADMIN / FUNCIONÁRIOS - SISTEMA ANTIGO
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

module.exports = router;


const router = require("express").Router();

const auth = require("../middlewares/auth");
const customerAuth = require("../middlewares/customerAuth");

const {
  createOrder,
  getOrders,
  getOrderById,
  getMyOrders,
  updateOrderStatus,
  cancelOrder
} = require("../controllers/orders");

// PEDIDOS DO SITE

router.post(
  "/online",
  customerAuth,
  (req, res, next) => {
    req.body.channel = "online";
    next();
  },
  createOrder
);

// PEDIDOS DO CLIENTE LOGADO

router.get("/my", customerAuth, getMyOrders);

// PDV

router.post(
  "/store",
  auth,
  (req, res, next) => {
    req.body.channel = "store";
    next();
  },
  createOrder
);

// ADMIN / FUNCIONÁRIOS

router.get("/", auth, getOrders);

router.get("/:orderId", auth, getOrderById);

router.patch("/:orderId/status", auth, updateOrderStatus);

router.patch("/:orderId/cancel", auth, cancelOrder);

module.exports = router;


const router = require("express").Router();
const mongoose = require("mongoose");

const {
    normalizePdvAdjustments
} = require("../utils/pdvManualAdjustments");

const {
    calculateCart,
    calculateOnlineCartPreview
} = require("../controllers/cart");

const auth = require("../middlewares/auth");

const storeAccess = require(
    "../middlewares/cash/storeAccess"
);

const CashSession = require(
    "../models/cash/cashSessions"
);

const CashRegister = require(
    "../models/cash/cashRegister"
);

// =====================================
// VALIDAR CARRINHO DO PDV
// =====================================

async function validatePdvCart(req, res, next) {
    try {
        const body = req.body || {};

        const {
            cashRegisterId,
            cashSessionId,
            items
        } = body;

        if (
            !mongoose.isValidObjectId(cashRegisterId) ||
            !mongoose.isValidObjectId(cashSessionId)
        ) {
            return res.status(400).json({
                message: "Selecione um caixa aberto"
            });
        }

        if (
            !Array.isArray(items) ||
            items.length === 0 ||
            items.length > 200
        ) {
            return res.status(400).json({
                message: "Carrinho inválido"
            });
        }

        const validItems = items.every(item =>
            item &&
            typeof item.productId === "string" &&
            mongoose.isValidObjectId(item.productId) &&
            Number.isSafeInteger(item.quantity) &&
            item.quantity > 0 &&
            item.quantity <= 10000
        );

        if (!validItems) {
            return res.status(400).json({
                message: "Itens do carrinho inválidos"
            });
        }

        const register = await CashRegister.findOne({
            _id: cashRegisterId,
            store: req.store._id,
            active: true
        }).select("_id");

        if (!register) {
            return res.status(403).json({
                message: "Caixa indisponível nesta unidade"
            });
        }

        const session = await CashSession.findOne({
            _id: cashSessionId,
            store: req.store._id,
            cashRegister: register._id,
            status: "open"
        }).select("_id");

        if (!session) {
            return res.status(409).json({
                message: "A sessão de caixa não está mais aberta"
            });
        }

        // Ajustes aceitos somente pelo fluxo
        // autenticado do Caixa da loja.

        req.pdvManualAdjustments =
            normalizePdvAdjustments(body);

        // O servidor determina o canal da venda.

        req.body = {
            storeId: String(req.store._id),

            channel: "store",

            items: items.map(item => ({
                productId: item.productId,
                quantity: item.quantity
            })),

            deliveryFee: 0
        };

        res.set("Cache-Control", "no-store");

        return next();

    } catch (error) {
        return next(error);
    }
}

// =====================================
// NOVO PDV
// =====================================

router.post(
    "/pdv/calculate",
    auth,
    storeAccess,
    validatePdvCart,
    calculateCart
);

// =====================================
// CÁLCULO LEGADO DO PDV
// =====================================

router.post(
    "/store/calculate",
    auth,
    storeAccess,
    (req, res, next) => {
        req.body.channel = "store";
        req.body.storeId = String(req.store._id);
        next();
    },
    calculateCart
);

// =====================================
// CARRINHO ONLINE
// =====================================

const { rateLimit } = require("express-rate-limit");

const onlineCartLimiter = rateLimit({

    windowMs: 60 * 1000,

    limit: 120,

    standardHeaders: "draft-7",

    legacyHeaders: false,

    message: {

        code: "ONLINE_CART_RATE_LIMIT",

        message:
            "Muitas consultas ao carrinho. Aguarde alguns instantes."
    }
});

router.post(
    "/online/calculate",
    onlineCartLimiter,
    calculateOnlineCartPreview
);

module.exports = router;

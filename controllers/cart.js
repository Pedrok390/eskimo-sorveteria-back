const mongoose = require("mongoose");

const {
    applyPdvAdjustments
} = require("../utils/pdvManualAdjustments");

const calculateCart =
  require("../utils/calculateCart");

module.exports.calculateCart = async (
  req,
  res,
  next
) => {
  try {
    const result =
      await calculateCart({
        storeId:
          req.body.storeId,

        items:
          req.body.items,

        channel:
          req.body.channel,

        discount:
          req.body.discount,

        surcharge:
          req.body.surcharge,

        deliveryFee:
          req.body.deliveryFee
      });

    return res.send(
      req.pdvManualAdjustments

        ? applyPdvAdjustments(
            result,
            req.pdvManualAdjustments
          )

        : result
    );

  } catch (error) {
    error.statusCode = 400;
    return next(error);
  }
};

module.exports.calculateOnlineCartPreview = async (req, res, next) => {
    try {
        const { storeId, items } = req.body || {};

        if (!mongoose.isValidObjectId(storeId)) {
            return res.status(400).send({
                message: "Loja inválida"
            });
        }

        if (
            !Array.isArray(items) ||
            items.length === 0 ||
            items.length > 50
        ) {
            return res.status(400).send({
                message: "Quantidade de itens inválida"
            });
        }

        const validItems = items.every((item) =>
            mongoose.isValidObjectId(item.productId) &&
            Number.isInteger(item.quantity) &&
            item.quantity > 0 &&
            item.quantity <= 100
        );

        if (!validItems) {
            return res.status(400).send({
                message: "Itens do carrinho inválidos"
            });
        }

        const result = await calculateCart({
            storeId,
            items: items.map(({ productId, quantity }) => ({
                productId,
                quantity
            })),
            channel: "online",
            deliveryFee: 0
        });

        return res.send(result);

    } catch (error) {
        error.statusCode = 400;
        return next(error);
    }
};
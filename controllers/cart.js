const {

    validateOnlineItems,

    isObjectId

} = require("../utils/onlineCartSecurity");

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

        if (!isObjectId(storeId)) {
            return res.status(400).send({
                message: "Loja inválida"
            });
        }

        const validation =
            validateOnlineItems(items);

        if (!validation.valid) {

            return res.status(400).send({

                code: validation.code,

                message: "Itens do carrinho inválidos."
            });
        }

        const result = await calculateCart({
            storeId,
            items: validation.items,
            channel: "online",
            deliveryFee: 0
        });

        return res.send(result);

    } catch (error) {
        error.statusCode = 400;
        return next(error);
    }
};

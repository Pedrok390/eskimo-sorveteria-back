const StoreProduct = require("../models/storeProducts");

// Lista os produtos de uma loja
module.exports.getStoreProducts = (req, res, next) => {
  const { storeId } = req.params;

  StoreProduct.find({
    store: storeId
  })
    .populate("product")
    .then((storeProducts) => {
      res.send(storeProducts);
    })
    .catch(next);
};

// Busca um produto específico de uma loja
module.exports.getStoreProductById = (req, res, next) => {
  const { storeProductId } = req.params;

  StoreProduct.findById(storeProductId)
    .populate("product")
    .then((storeProduct) => {
      if (!storeProduct) {
        return res.status(404).send({
          message: "Produto da loja não encontrado"
        });
      }

      return res.send(storeProduct);
    })
    .catch(next);
};

// Atualiza informações comerciais do produto
module.exports.updateStoreProduct = (req, res, next) => {
  const { storeProductId } = req.params;

  const {
    price,
    costPrice,
    stock,
    minimumStock,
    available,
    availableOnline
  } = req.body;

  const filter = {
    _id: storeProductId
  };

  if (stock !== undefined) {

      const numericStock = Number(stock);

      if (
          stock === null ||
          stock === "" ||
          !Number.isFinite(numericStock) ||
          numericStock < 0
      ) {
          return res.status(400).send({
              message: "Estoque inválido"
          });
      }

      filter.$expr = {
          $lte: [
              {
                  $ifNull: [
                      "$reservedStock",
                      0
                  ]
              },
              numericStock
          ]
      };
  }
  StoreProduct.findOneAndUpdate(
    filter,
    {
      $set: {
        ...(price !== undefined && { price }),
        ...(costPrice !== undefined && { costPrice }),
        ...(stock !== undefined && { stock }),
        ...(minimumStock !== undefined && { minimumStock }),
        ...(available !== undefined && { available }),
        ...(availableOnline !== undefined && { availableOnline })
      }
    },
    {
      new: true,
      runValidators: true
    }
  )
    .populate("product")
    .then((storeProduct) => {
      
      if (!storeProduct) {
        return res.status(409).send({
            message:
                "Produto não encontrado ou estoque " +
                "inferior à quantidade reservada"
        });
    }

      return res.send(storeProduct);
    })
    .catch(next);
};
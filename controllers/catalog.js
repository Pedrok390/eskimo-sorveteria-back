
const mongoose = require("mongoose");
const Store = require("../models/stores");
const StoreProduct = require("../models/storeProducts");
const {
    getAvailableStock,
    availableStockExpression
} = require("../utils/stock");

module.exports.getStoreCatalog = async (req, res, next) => {
  try {
    const { storeId } = req.params;

    // =====================================
    // VALIDAR ID DA LOJA
    // =====================================

    if (!mongoose.isValidObjectId(storeId)) {
      return res.status(400).send({
        message: "ID da loja inválido"
      });
    }

    // =====================================
    // VERIFICAR LOJA
    // =====================================

    const store = await Store.findOne({
      _id: storeId,
      active: true
    }).select("_id");

    if (!store) {
      return res.status(404).send({
        message: "Loja não encontrada ou inativa"
      });
    }

    // =====================================
    // BUSCAR PRODUTOS DA LOJA
    // =====================================

    const storeProducts = await StoreProduct.find({
        store: storeId,

        available: true,

        availableOnline: true,

        $expr: {
            $gt: [
                availableStockExpression(),
                0
            ]
        }
    })
      .select("product price stock reservedStock")
      .populate({
        path: "product",
        select:
          "name category description image.url " +
          "ingredients allergy gluten nutrition"
      })
      .lean();

    // =====================================
    // FORMATAR CATÁLOGO
    // =====================================

    const catalog = storeProducts
      .filter((item) => item.product)
      .map((item) => ({
        _id: item.product._id,

        storeProductId: item._id,

        name: item.product.name,

        category: item.product.category,

        description: item.product.description,

        image: item.product.image,

        ingredients: item.product.ingredients,

        allergy: item.product.allergy || [],

        gluten: item.product.gluten,

        nutrition: item.product.nutrition,

        price: item.price,

        stock: getAvailableStock(item),

        available: true,

        availableOnline: true
      }));

    return res.send(catalog);

  } catch (error) {
    return next(error);
  }
};

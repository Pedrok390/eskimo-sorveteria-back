
const StoreProduct = require("../models/storeProducts");

// =====================================
// CONSULTA DE PRODUTOS
// =====================================

function restrictCost(query, req) {
    if (req.currentUser?.role !== "owner") {
        query.select("-costPrice");
    }

    return query;
}

module.exports.getStoreProducts = async (req, res, next) => {
    try {
        const query = StoreProduct.find({
            store: req.store._id
        }).populate("product");

        const products = await restrictCost(query, req);

        res.set("Cache-Control", "no-store");

        return res.send(products);

    } catch (error) {
        return next(error);
    }
};

module.exports.getStoreProductById = async (req, res, next) => {
    try {
        const query = StoreProduct.findOne({
            _id: req.params.storeProductId,
            store: req.store._id
        }).populate("product");

        const product = await restrictCost(query, req);

        if (!product) {
            return res.status(404).send({
                message: "Produto da loja não encontrado"
            });
        }

        return res.send(product);

    } catch (error) {
        return next(error);
    }
};

// =====================================
// ATUALIZAÇÃO LEGADA
// =====================================

module.exports.updateStoreProduct = async (req, res, next) => {
    try {
        const body = req.body || {};

        if (req.currentUser?.role !== "owner") {
            return res.status(403).send({
                message: "Operação exclusiva do proprietário"
            });
        }

        const protectedFields = [
            "price",
            "costPrice",
            "minimumStock",
            "commercialModes",
            "promotionMode",
            "customPromotion"
        ];

        if (protectedFields.some(field =>
            Object.prototype.hasOwnProperty.call(body, field)
        )) {
            return res.status(409).send({
                message:
                    "Utilize o cadastro de produtos ou " +
                    "as configurações da categoria para " +
                    "alterar os valores comerciais."
            });
        }

        if (
            Object.prototype.hasOwnProperty.call(body, "stock") ||
            Object.prototype.hasOwnProperty.call(body, "reservedStock")
        ) {
            return res.status(409).send({
                message:
                    "Utilize o módulo de movimentações " +
                    "para alterar o estoque."
            });
        }

        const update = {};

        for (const field of [
            "available",
            "availableOnline"
        ]) {
            if (body[field] === undefined) continue;

            if (
                body[field] !== true &&
                body[field] !== false &&
                body[field] !== "true" &&
                body[field] !== "false"
            ) {
                return res.status(400).send({
                    message: "Disponibilidade inválida"
                });
            }

            update[field] =
                body[field] === true ||
                body[field] === "true";
        }

        if (Object.keys(update).length === 0) {
            return res.status(400).send({
                message: "Nenhuma alteração válida informada"
            });
        }

        const record = await StoreProduct.findOneAndUpdate(
            {
                _id: req.params.storeProductId,
                store: req.store._id
            },
            {
                $set: update
            },
            {
                new: true,
                runValidators: true
            }
        ).populate("product");

        if (!record) {
            return res.status(404).send({
                message: "Produto da loja não encontrado"
            });
        }

        return res.send(record);

    } catch (error) {
        return next(error);
    }
};

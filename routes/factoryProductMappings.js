const router = require("express").Router();

const auth = require("../middlewares/auth");

const storeAccess = require(
    "../middlewares/cash/storeAccess"
);

const Supplier = require("../models/suppliers");

const {
    getMappings,
    saveMapping
} = require("../controllers/factoryProductMappings");

function requireOwner(req, res, next) {
    if (req.currentUser?.role !== "owner") {
        return res.status(403).send({
            message:
                "Operação exclusiva do proprietário."
        });
    }

    return next();
}

async function requireSupplier(req, res, next) {
    try {
        const { supplierId } = req.params;

        if (!/^[a-f0-9]{24}$/i.test(supplierId)) {
            return res.status(400).send({
                message: "Fornecedor inválido."
            });
        }

        const supplier =
            await Supplier.findOne({
                _id: supplierId,

                store: req.store._id,

                type: "factory"
            }).lean();

        if (!supplier) {
            return res.status(404).send({
                message:
                    "Fornecedor não encontrado."
            });
        }

        req.supplier = supplier;

        return next();

    } catch (error) {
        return next(error);
    }
}



function requireFactoryPurchaseOperator(req, res, next) {

    if (

        !["owner", "employee"].includes(
            req.currentUser?.role
        ) ||

        !req.currentUser?._id ||

        !req.store?._id

    ) {

        return res.status(403).send({

            message: "Operação não autorizada."
        });
    }

    // Esta autorização existe somente nas
    // rotas operacionais explicitamente liberadas.

    req.factoryPurchaseOperational = true;

    return next();
}


const guards = [
    auth,
    storeAccess,
    requireOwner,
    requireSupplier
];

const base =
    "/store/:storeId/supplier/:supplierId";

router.get(
    base,
    auth,

    storeAccess,

    requireFactoryPurchaseOperator,

    requireSupplier,
    getMappings
);

router.put(
    base + "/:factoryCode",
    ...guards,
    saveMapping
);

module.exports = router;

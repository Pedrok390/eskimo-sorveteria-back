const router = require("express").Router();

const auth = require(
    "../middlewares/auth"
);

const storeAccess = require(
    "../middlewares/cash/storeAccess"
);

const {
    getSuppliers,
    getSupplierById,
    createSupplier,
    updateSupplier
} = require("../controllers/suppliers");

function requireOwner(req, res, next) {
    if (req.currentUser?.role !== "owner") {
        return res.status(403).send({
            message:
                "Operacao exclusiva do proprietario."
        });
    }

    return next();
}

const guards = [
    auth,
    storeAccess,
    requireOwner
];

router.get(
    "/store/:storeId",
    ...guards,
    getSuppliers
);

router.get(
    "/store/:storeId/:supplierId",
    ...guards,
    getSupplierById
);

router.post(
    "/store/:storeId",
    ...guards,
    createSupplier
);

router.patch(
    "/store/:storeId/:supplierId",
    ...guards,
    updateSupplier
);

module.exports = router;

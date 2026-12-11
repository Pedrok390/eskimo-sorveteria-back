const { fail } = require("./validation");

function scope(req) {

    if (
        !(

            req.currentUser?.role === "owner" ||

            (

                req.currentUser?.role === "employee" &&

                req.factoryPurchaseOperational === true
            )
        ) ||
        !req.currentUser?._id ||
        !req.store?._id ||
        !req.supplier?._id ||
        req.supplier.type !== "factory" ||
        String(req.supplier.store) !==
            String(req.store._id)
    ) {
        fail("Operação não autorizada.", 403);
    }

    return {
        store: req.store._id,
        supplier: req.supplier._id
    };
}

function handleError(error, res, next) {

    if (
        [400, 403, 404, 409, 413].includes(
            error.statusCode
        )
    ) {
        return res.status(error.statusCode).send({
            message: error.message
        });
    }

    if (error.name === "ValidationError") {
        return res.status(400).send({
            message: "Dados do pedido inválidos."
        });
    }

    if (error.code === 11000) {
        return res.status(409).send({
            message:
                "Conflito de gravação. Atualize os pedidos."
        });
    }

    return next(error);
}

function noCache(res) {
    res.set("Cache-Control", "no-store");
}

module.exports = {
    scope,
    handleError,
    noCache
};


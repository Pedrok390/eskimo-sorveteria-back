
module.exports = (req, res, next) => {

    if (
        process.env.PAYMENTS_V2_ENABLED !== "true"
    ) {

        return res.status(503).send({

            code: "CHECKOUT_V2_DISABLED",

            message:
                "Novo checkout temporariamente indisponível"

        });
    }

    const testClientId =
        process.env.MP_TEST_BUYER_CLIENT_ID;

    if (

        !testClientId ||

        !req.client?._id ||

        String(req.client._id) !== testClientId

    ) {

        return res.status(403).send({

            message:
                "Cliente não autorizado para este ambiente"

        });
    }

    next();
};


const {

    startOnlineCheckout,

    refreshOnlineCheckout,

    cancelOnlineCheckout

} = require(
    "../services/checkout/checkoutFlowService"
);

const {

    getCheckoutView

} = require(
    "../services/checkout/checkoutViewService"
);

// =====================================
// TRATAMENTO DE ERROS
// =====================================

function handleCheckoutError(
    error,
    res
) {

    if (
        error.code === "CHECKOUT_AMOUNT_CHANGED"
    ) {

        return res.status(409).send({

            code: error.code,

            message: error.message,

            expectedAmountInCents:
                error.details?.expectedAmountInCents,

            currentAmountInCents:
                error.details?.currentAmountInCents,

            delivery:
                error.details?.delivery

        });
    }


    if (error.code === "DELIVERY_UNAVAILABLE") {

        return res.status(409).send({

            code: error.code,

            message: error.message
        });
    }

    if (error.code === "ONLINE_STORE_CLOSED") {

        return res.status(409).send({

            code: error.code,

            message: error.message,

            reason: error.reason
        });
    }

    const status =
        Number(error.statusCode);

    if (
        [400, 401, 403, 404, 409].includes(status)
    ) {

        return res.status(status).send({

            message: error.message,

            code:
                error.code === "CHECKOUT_NOT_FOUND"
                    ? error.code
                    : null

        });
    }

    console.error(

        "Erro Checkout V2",

        {

            errorName: error.name,

            statusCode:
                error.statusCode || null

        }

    );

    return res.status(

        [502, 503].includes(status)
            ? status
            : 500

    ).send({

        message:
            "Não foi possível concluir a operação. " +
            "Consulte a situação do checkout."

    });
}

// =====================================
// INICIAR CHECKOUT
// =====================================

module.exports.createCheckoutV2 =
    async (req, res) => {

        try {

            const {

                storeId,

                addressId,

                items,

                cpf,

                fiscalRecipientCpf,

                requestId,

                expectedAmountInCents

            } = req.body || {};

            const checkout =
                await startOnlineCheckout({

                    client: req.client,

                    storeId,

                    addressId,

                    items,

                    cpf,

                    fiscalRecipientCpf,

                    requestId,

                    expectedAmountInCents

                });

            return res.status(

                checkout.requiresRecovery
                    ? 202
                    : 200

            ).send(checkout);

        } catch (error) {

            return handleCheckoutError(
                error,
                res
            );
        }
    };

// =====================================
// CONSULTAR CHECKOUT
// =====================================

module.exports.getCheckoutV2 =
    async (req, res) => {

        try {

            const checkout =
                await getCheckoutView({

                    clientId: req.client._id,

                    checkoutId:
                        req.params.checkoutId

                });

            return res.send(checkout);

        } catch (error) {

            return handleCheckoutError(
                error,
                res
            );
        }
    };

// =====================================
// BUSCAR CHECKOUT PELO REQUEST ID
// =====================================

module.exports.getCheckoutV2ByRequestId =
    async (req, res) => {

        try {

            const checkout =
                await getCheckoutView({

                    clientId: req.client._id,

                    requestId:
                        req.params.requestId

                });

            return res.send(checkout);

        } catch (error) {

            return handleCheckoutError(
                error,
                res
            );
        }
    };

// =====================================
// ATUALIZAR CHECKOUT
// =====================================

module.exports.refreshCheckoutV2 =
    async (req, res) => {

        try {

            const checkout =
                await refreshOnlineCheckout({

                    clientId: req.client._id,

                    checkoutId:
                        req.params.checkoutId

                });

            return res.send(checkout);

        } catch (error) {

            return handleCheckoutError(
                error,
                res
            );
        }
    };

// =====================================
// CANCELAR CHECKOUT
// =====================================

module.exports.cancelCheckoutV2 =
    async (req, res) => {

        try {

            const checkout =
                await cancelOnlineCheckout({

                    clientId: req.client._id,

                    checkoutId:
                        req.params.checkoutId

                });

            return res.send(checkout);

        } catch (error) {

            return handleCheckoutError(
                error,
                res
            );
        }
    };

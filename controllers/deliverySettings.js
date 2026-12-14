"use strict";

const Store = require("../models/stores");

const {

    readDeliverySettings,

    describeDeliverySettings,

    validateDeliverySettingsInput

} = require(
    "../services/delivery/deliverySettingsPolicy"
);

function ownerFilter(req) {

    if (

        req.currentUser?.role !== "owner" ||

        !req.currentUser?._id ||

        !req.store?._id

    ) {

        const error = new Error(
            "Acesso nao autorizado."
        );

        error.statusCode = 403;

        throw error;
    }

    return {

        _id: req.store._id,

        active: true,

        owners: req.currentUser._id
    };
}

module.exports.getDeliverySettings = async (
    req,
    res,
    next
) => {

    try {

        res.set("Cache-Control", "no-store");

        const store =
            await Store.findOne(
                ownerFilter(req)
            );

        if (!store) {

            return res.status(403).send({

                message:
                    "Loja nao autorizada."
            });
        }

        return res.send({

            settings:
                describeDeliverySettings(store)
        });

    } catch (error) {

        return next(error);
    }
};

module.exports.updateDeliverySettings = async (
    req,
    res,
    next
) => {

    try {

        res.set("Cache-Control", "no-store");

        const filter = ownerFilter(req);

        const input =
            validateDeliverySettingsInput(req.body);

        const current =
            await Store.findOne(filter);

        if (!current) {

            return res.status(403).send({

                message:
                    "Loja nao autorizada."
            });
        }

        const previous =
            readDeliverySettings(current);

        if (previous.revision !== input.revision) {

            return res.status(409).send({

                code: "DELIVERY_SETTINGS_CHANGED",

                message:

                    "As configuracoes foram alteradas em outro terminal. " +

                    "Atualize a pagina antes de salvar."
            });
        }

        // Compatibilidade com lojas anteriores
        // a criacao da configuracao logistica.

        if (input.revision === 0) {

            filter.$or = [

                {
                    "deliverySettings.revision": 0
                },

                {
                    "deliverySettings.revision": {
                        $exists: false
                    }
                }
            ];

        } else {

            filter["deliverySettings.revision"] =
                input.revision;
        }

        const updated =
            await Store.findOneAndUpdate(

                filter,

                {

                    $set: {

                        "deliverySettings.provider":
                            input.provider,

                        "deliverySettings.enabled":
                            input.enabled,

                        "deliverySettings.revision":
                            input.revision + 1
                    }
                },

                {

                    returnDocument: "after",

                    runValidators: true
                }
            );

        if (!updated) {

            return res.status(409).send({

                code: "DELIVERY_SETTINGS_CHANGED",

                message:
                    "Configuracao alterada. Atualize a pagina."
            });
        }

        return res.send({

            message:
                "Configuracoes logisticas salvas.",

            settings:
                describeDeliverySettings(updated)
        });

    } catch (error) {

        return next(error);
    }
};

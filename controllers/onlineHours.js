
"use strict";

const Store = require("../models/stores");

const {
    TIME_ZONE,
    normalizeOnlineHours,
    evaluateOnlineHours
} = require("../services/stores/onlineHours");

function validId(value) {

    return typeof value === "string" &&

        /^[a-f0-9]{24}$/i.test(value);
}

function ownerFilter(req) {

    const user = req.currentUser;

    if (
        user?.role !== "owner" ||
        user.active !== true ||
        !validId(String(user._id)) ||
        !validId(req.params.storeId)
    ) {
        return null;
    }

    return {

        _id: req.params.storeId,

        owners: user._id,

        active: true
    };
}

function serialize(store) {

    return {

        storeId: String(store._id),

        timeZone: TIME_ZONE,

        revision: store.onlineHoursRevision ?? 0,

        settings: store.onlineHours ?? null,

        status: evaluateOnlineHours(store)
    };
}

function createOnlineHoursController({
    storeModel = Store
} = {}) {

    async function getOnlineHours(req, res, next) {

        res.set("Cache-Control", "no-store");

        try {

            const filter = ownerFilter(req);

            if (!filter) {

                return res.status(403).json({
                    message: "Unidade nao autorizada"
                });
            }

            const store = await storeModel.findOne(
                filter
            ).lean();

            if (!store) {

                return res.status(403).json({
                    message: "Unidade nao autorizada"
                });
            }

            return res.json(serialize(store));

        } catch (error) {

            return next(error);
        }
    }

    async function updateOnlineHours(req, res, next) {

        res.set("Cache-Control", "no-store");

        try {

            const filter = ownerFilter(req);

            if (!filter) {

                return res.status(403).json({
                    message: "Unidade nao autorizada"
                });
            }

            const body = req.body;

            if (
                !body ||
                typeof body !== "object" ||
                Array.isArray(body) ||
                Object.keys(body).length !== 2 ||
                !Object.hasOwn(body, "settings") ||
                !Number.isSafeInteger(body.revision) ||
                body.revision < 0
            ) {

                return res.status(400).json({
                    message: "Configuracao invalida"
                });
            }

            let settings;

            try {

                settings = normalizeOnlineHours(
                    body.settings
                );

            } catch (error) {

                return res.status(400).json({

                    code: error.code,

                    message: "Horario online invalido"
                });
            }

            // Controle de concorrencia.
            // Evitar que duas telas abertas
            // sobrescrevam alteracoes recentes.

            const versionFilter = body.revision === 0

                ? {
                    $or: [
                        { onlineHoursRevision: 0 },
                        {
                            onlineHoursRevision: {
                                $exists: false
                            }
                        }
                    ]
                }

                : {
                    onlineHoursRevision: body.revision
                };

            const store = await storeModel.findOneAndUpdate({

                ...filter,

                ...versionFilter

            }, {

                $set: {
                    onlineHours: settings
                },

                $inc: {
                    onlineHoursRevision: 1
                }

            }, {

                returnDocument: "after",

                runValidators: true
            });

            if (!store) {

                const exists =
                    await storeModel.exists(filter);

                return res.status(exists ? 409 : 403)
                    .json({

                        message: exists

                            ? "Configuracao alterada em outra tela. Atualize a pagina."

                            : "Unidade nao autorizada"
                    });
            }

            return res.json({

                ...serialize(store),

                message:
                    "Horarios salvos com sucesso"
            });

        } catch (error) {

            return next(error);
        }
    }

    async function getPublicOnlineStatus(req, res, next) {

        res.set("Cache-Control", "no-store");

        try {

            if (!validId(req.params.storeId)) {

                return res.status(400).json({
                    message: "Unidade invalida"
                });
            }

            const store = await storeModel.findOne({

                _id: req.params.storeId,

                active: true

            }).select(

                "_id active onlineHours"

            ).lean();

            if (!store) {

                return res.status(404).json({
                    message: "Unidade indisponivel"
                });
            }

            const status =
                evaluateOnlineHours(store);

            // Nao expor configuracoes privadas,
            // proprietarios ou revisao administrativa.

            return res.json({

                storeId: String(store._id),

                open: status.open,

                configured: status.configured,

                reason: status.reason,

                timeZone: status.timeZone,

                evaluatedAt: status.evaluatedAt,

                opensAt: status.opensAt ?? null,

                closesAt: status.closesAt ?? null
            });

        } catch (error) {

            return next(error);
        }
    }

    return {

        getOnlineHours,

        updateOnlineHours,

        getPublicOnlineStatus
    };
}

module.exports = {

    ...createOnlineHoursController(),

    createOnlineHoursController
};

const { factoryEmailScope } = require("../../utils/factoryOrders/emailSettings");

const { factoryEmailPreviewError } = require("../../services/factoryOrders/emailPreview");

const { serializeFactoryDispatch } = require("../../utils/factoryOrders/dispatchSerialization");

const { validateFactoryDeliveryResponse, factoryDeliveryLookupEnabled, retrieveFactoryDelivery } = require("../../services/factoryOrders/deliveryLookup");

module.exports.getFactoryOrderEmailStatus =
    async function getFactoryOrderEmailStatus(
        req,
        res,
        next
    ) {

        try {

            res.set(
                "Cache-Control",
                "private, no-store"
            );

            const scope =
                factoryEmailScope(req);

            if (!scope) {

                throw factoryEmailPreviewError(
                    403,
                    "Acesso não autorizado."
                );
            }

            const orderId =
                req.params.orderId;

            if (
                !/^[a-f0-9]{24}$/i.test(
                    String(orderId || "")
                )
            ) {

                throw factoryEmailPreviewError(
                    400,
                    "Pedido inválido."
                );
            }

            const FactoryOrder =
                require("../../models/factoryOrders");

            const order =
                await FactoryOrder.findOne({

                    _id: orderId,

                    store: req.store._id,

                    supplier: req.supplier._id

                })
                    .select("revision emailDispatch")
                    .lean();

            if (!order) {

                throw factoryEmailPreviewError(
                    404,
                    "Pedido não encontrado."
                );
            }

            return res.json({

                storeId:
                    String(req.store._id),

                supplierId:
                    String(req.supplier._id),

                orderId:
                    String(order._id),

                revision:
                    order.revision,

                dispatch:
                    serializeFactoryDispatch(
                        order.emailDispatch
                    )
            });

        } catch (error) {

            if (
                [400, 403, 404, 409]
                    .includes(error.statusCode)
            ) {

                return res.status(
                    error.statusCode
                ).json({
                    message: error.message
                });
            }

            return next(error);
        }
    };

module.exports.refreshFactoryOrderEmailDelivery =
    async function refreshFactoryOrderEmailDelivery(
        req,
        res,
        next
    ) {

        try {

            res.set(
                "Cache-Control",
                "private, no-store"
            );

            const scope = factoryEmailScope(req);

            if (!scope) {

                return res.status(403).json({
                    message: "Acesso não autorizado."
                });
            }

            const orderId = req.params.orderId;

            if (
                !/^[a-f0-9]{24}$/i.test(
                    String(orderId || "")
                )
            ) {

                return res.status(400).json({
                    message: "Pedido inválido."
                });
            }

            const FactoryOrder =
                require("../../models/factoryOrders");

            const filter = {

                _id: orderId,

                store: req.store._id,

                supplier: req.supplier._id
            };

            const order =
                await FactoryOrder.findOne(filter)
                    .select("revision emailDispatch")
                    .lean();

            if (!order) {

                return res.status(404).json({
                    message: "Pedido não encontrado."
                });
            }

            const dispatch = order.emailDispatch;

            function responseData(current, extra = {}) {

                return {

                    storeId: String(req.store._id),

                    supplierId: String(req.supplier._id),

                    orderId: String(order._id),

                    revision: order.revision,

                    dispatch:
                        serializeFactoryDispatch(current),

                    ...extra
                };
            }

            // =====================================
            // SIMULACOES NUNCA CONSULTAM O RESEND
            // =====================================

            if (

                dispatch?.snapshot?.deliveryMode ===
                    "simulation"

            ) {

                return res.json(

                    responseData(dispatch, {

                        refreshed: false,

                        reason: "simulation",

                        message:

                            "Envio simulado. Nenhuma consulta ao Resend foi realizada."
                    })
                );
            }

            if (

                dispatch?.status !== "accepted" ||

                dispatch.snapshot?.deliveryMode !==
                    "live" ||

                !/^[a-zA-Z0-9_-]{1,200}$/
                    .test(dispatch.providerId || "")

            ) {

                return res.status(409).json(

                    responseData(dispatch, {

                        refreshed: false,

                        message:

                            "O pedido não possui um envio real confirmado pelo provedor."
                    })
                );
            }

            if (!factoryDeliveryLookupEnabled()) {

                return res.status(409).json(

                    responseData(dispatch, {

                        refreshed: false,

                        message:

                            "A consulta de entrega está desabilitada neste ambiente."
                    })
                );
            }

            // =====================================
            // BLOQUEAR CONSULTAS CONCORRENTES
            // =====================================

            const now = new Date();

            const cutoff = new Date(
                now.getTime() - 60000
            );

            const dispatchFilter = {

                ...filter,

                revision: order.revision,

                "emailDispatch.status": "accepted",

                "emailDispatch.providerId":
                    dispatch.providerId,

                "emailDispatch.snapshot.deliveryMode":
                    "live"
            };

            const claimed =
                await FactoryOrder.findOneAndUpdate(

                    {

                        ...dispatchFilter,

                        $or: [

                            {
                                "emailDispatch.delivery.lastAttemptAt":
                                    null
                            },

                            {
                                "emailDispatch.delivery.lastAttemptAt":
                                    { $lte: cutoff }
                            }
                        ]
                    },

                    {

                        $set: {

                            "emailDispatch.delivery.lastAttemptAt":
                                now
                        }
                    },

                    {

                        returnDocument: "after",

                        runValidators: true,

                        timestamps: false
                    }

                )
                    .select("emailDispatch")
                    .lean();

            if (!claimed) {

                return res.status(429).json({

                    message:

                        "Aguarde 60 segundos entre as consultas de entrega."
                });
            }

            const claimFilter = {

                ...dispatchFilter,

                "emailDispatch.delivery.lastAttemptAt":
                    now
            };

            // =====================================
            // CONSULTAR PROVEDOR
            // =====================================

            let event;

            try {

                const data =
                    await retrieveFactoryDelivery(
                        dispatch.providerId
                    );

                event =
                    validateFactoryDeliveryResponse(
                        data,
                        dispatch
                    );

            } catch (error) {

                const allowedErrors = [

                    "PROVIDER_TIMEOUT",

                    "PROVIDER_LOOKUP_FAILED",

                    "PROVIDER_RESPONSE_MISMATCH",

                    "INVALID_DELIVERY_EVENT"
                ];

                const errorCode =

                    allowedErrors.includes(error.message)

                        ? error.message

                        : "PROVIDER_LOOKUP_FAILED";

                const failed =
                    await FactoryOrder.findOneAndUpdate(

                        claimFilter,

                        {

                            $set: {

                                "emailDispatch.delivery.errorCode":
                                    errorCode
                            }
                        },

                        {

                            returnDocument: "after",

                            runValidators: true,

                            timestamps: false
                        }

                    )
                        .select("emailDispatch")
                        .lean();

                if (!failed) {

                    return res.status(409).json({

                        message:

                            "O estado da consulta foi alterado."
                    });
                }

                return res.status(502).json(

                    responseData(failed.emailDispatch, {

                        refreshed: false,

                        message:

                            "Não foi possível consultar o Resend. O último resultado confirmado foi preservado."
                    })
                );
            }

            // =====================================
            // REGISTRAR ULTIMO EVENTO
            // =====================================

            const updated =
                await FactoryOrder.findOneAndUpdate(

                    claimFilter,

                    {

                        $set: {

                            "emailDispatch.delivery.lastDeliveryEvent":
                                event,

                            "emailDispatch.delivery.checkedAt":
                                new Date(),

                            "emailDispatch.delivery.errorCode":
                                ""
                        }
                    },

                    {

                        returnDocument: "after",

                        runValidators: true,

                        timestamps: false
                    }

                )
                    .select("emailDispatch")
                    .lean();

            if (!updated) {

                return res.status(409).json({

                    message:

                        "O estado do pedido foi alterado durante a consulta."
                });
            }

            return res.json(

                responseData(updated.emailDispatch, {

                    refreshed: true,

                    message:

                        "Situação da entrega atualizada."
                })
            );

        } catch (error) {

            return next(error);
        }
    };


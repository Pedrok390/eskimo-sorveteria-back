const { factoryEmailScope } = require("../../utils/factoryOrders/emailSettings");

const { factoryEmailPreviewError } = require("../../services/factoryOrders/emailPreview");

const { serializeFactoryDispatch } = require("../../utils/factoryOrders/dispatchSerialization");

const FACTORY_RECOVERY_WAIT_MS =
    120000;

const FACTORY_RECOVERY_MAX_HISTORY =
    20;

function factoryDispatchRecoveryEligibility(
    order,
    now = new Date()
) {

    const dispatch =
        order.emailDispatch;

    const history =
        order.emailDispatchHistory || [];

    if (order.status !== "draft") {

        return {

            eligible: false,

            reason: "ORDER_NOT_DRAFT"
        };
    }

    if (!dispatch) {

        return {

            eligible: false,

            reason: "NO_ACTIVE_DISPATCH"
        };
    }

    if (
        history.length >=
            FACTORY_RECOVERY_MAX_HISTORY
    ) {

        return {

            eligible: false,

            reason: "RECOVERY_LIMIT_REACHED"
        };
    }

    if (
        dispatch.providerId ||
        dispatch.acceptedAt
    ) {

        return {

            eligible: false,

            reason: "PROVIDER_ALREADY_REGISTERED"
        };
    }

    if (dispatch.status === "reserved") {

        const updatedAt =
            new Date(dispatch.updatedAt);

        if (
            !Number.isFinite(
                updatedAt.getTime()
            )
        ) {

            return {

                eligible: false,

                reason: "INVALID_RESERVATION_DATE"
            };
        }

        const availableAt = new Date(

            updatedAt.getTime() +

            FACTORY_RECOVERY_WAIT_MS
        );

        if (now < availableAt) {

            return {

                eligible: false,

                reason: "RESERVATION_STILL_RECENT",

                availableAt
            };
        }

        return {

            eligible: true,

            reason: "INTERRUPTED_RESERVATION",

            availableAt
        };
    }

    if (

        dispatch.status === "rejected" &&

        dispatch.safeToRelease === true

    ) {

        return {

            eligible: true,

            reason: "REJECTED_BEFORE_PROVIDER"
        };
    }

    return {

        eligible: false,

        reason: "MANUAL_INVESTIGATION_REQUIRED"
    };
}

// =====================================
// SERIALIZAR HISTORICO DE RECUPERACAO
// =====================================

function serializeFactoryRecovery(order) {

    const dispatch =
        order.emailDispatch;

    const history =
        order.emailDispatchHistory || [];

    return {

        orderId:
            String(order._id),

        revision:
            order.revision,

        dispatch:
            serializeFactoryDispatch(dispatch),

        claimId:
            dispatch?.claimId || null,

        recovery:
            factoryDispatchRecoveryEligibility(order),

        history:
            history.map(item => ({

                status:
                    item.dispatch?.status,

                mode:
                    item.dispatch?.snapshot?.deliveryMode ||
                    null,

                recipient:
                    item.dispatch?.snapshot?.recipient ||
                    "",

                errorCode:
                    item.dispatch?.errorCode || "",

                reservedAt:
                    item.dispatch?.reservedAt || null,

                reason:
                    item.reason,

                releasedAt:
                    item.releasedAt,

                releasedBy:
                    String(item.releasedBy),

                previousRevision:
                    item.previousRevision,

                nextRevision:
                    item.nextRevision
            }))
    };
}

// =====================================
// CONSULTAR PEDIDO PARA RECUPERACAO
// =====================================

async function findFactoryRecoveryOrder(req) {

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

    const filter = {

        _id: orderId,

        store: req.store._id,

        supplier: req.supplier._id
    };

    const order =
        await FactoryOrder.findOne(filter)
            .select("+emailDispatchHistory")
            .lean();

    if (!order) {

        throw factoryEmailPreviewError(
            404,
            "Pedido não encontrado."
        );
    }

    return {
        FactoryOrder,
        filter,
        order
    };
}

// =====================================
// CONSULTAR POSSIBILIDADE DE RECUPERACAO
// =====================================

module.exports.getFactoryOrderEmailRecovery =
    async function getFactoryOrderEmailRecovery(
        req,
        res,
        next
    ) {

        try {

            res.set(
                "Cache-Control",
                "private, no-store"
            );

            const { order } =
                await findFactoryRecoveryOrder(req);

            return res.json({

                storeId:
                    String(req.store._id),

                supplierId:
                    String(req.supplier._id),

                ...serializeFactoryRecovery(order)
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

// =====================================
// LIBERAR RESERVA COM SEGURANCA
// =====================================

module.exports.releaseFactoryOrderEmailDispatch =
    async function releaseFactoryOrderEmailDispatch(
        req,
        res,
        next
    ) {

        try {

            res.set(
                "Cache-Control",
                "private, no-store"
            );

            const {
                FactoryOrder,
                filter,
                order
            } = await findFactoryRecoveryOrder(req);

            const input =
                req.body;

            const allowed = [

                "expectedRevision",

                "claimId",

                "reason",

                "confirmed"
            ];

            if (

                !input ||

                typeof input !== "object" ||

                Array.isArray(input) ||

                Object.keys(input).some(
                    key => !allowed.includes(key)
                ) ||

                input.confirmed !== true ||

                !Number.isSafeInteger(
                    input.expectedRevision
                ) ||

                input.expectedRevision < 1 ||

                input.expectedRevision >=
                    Number.MAX_SAFE_INTEGER ||

                typeof input.claimId !== "string" ||

                !/^[a-f0-9-]{36}$/i
                    .test(input.claimId) ||

                typeof input.reason !== "string"

            ) {

                throw factoryEmailPreviewError(

                    400,

                    "Confirmação de recuperação inválida."
                );
            }

            const reason =
                input.reason.trim();

            if (

                reason.length < 10 ||

                reason.length > 500 ||

                /[\u0000-\u001f\u007f]/.test(reason)

            ) {

                throw factoryEmailPreviewError(

                    400,

                    "Informe um motivo entre 10 e 500 caracteres."
                );
            }

            const dispatch =
                order.emailDispatch;

            if (

                order.revision !==
                    input.expectedRevision ||

                !dispatch ||

                dispatch.claimId !== input.claimId

            ) {

                throw factoryEmailPreviewError(

                    409,

                    "O pedido ou a reserva foi alterado. Recarregue os detalhes."
                );
            }

            const now =
                new Date();

            const eligibility =
                factoryDispatchRecoveryEligibility(
                    order,
                    now
                );

            if (!eligibility.eligible) {

                return res.status(409).json({

                    message:

                        "Este envio não pode ser liberado com segurança.",

                    recovery:
                        eligibility
                });
            }

            // =====================================
            // FILTRO ATOMICO DE SEGURANCA
            // =====================================

            const recoveryFilter = {

                ...filter,

                status: "draft",

                revision:
                    input.expectedRevision,

                "emailDispatch.claimId":
                    input.claimId,

                "emailDispatch.status":
                    dispatch.status,

                "emailDispatch.providerId":
                    "",

                "emailDispatch.acceptedAt":
                    null,

                "emailDispatchHistory.19": {
                    $exists: false
                }
            };

            if (dispatch.status === "reserved") {

                recoveryFilter[
                    "emailDispatch.updatedAt"
                ] = {

                    $eq:
                        dispatch.updatedAt,

                    $lte:
                        new Date(
                            now.getTime() -
                            FACTORY_RECOVERY_WAIT_MS
                        )
                };

            } else if (
                dispatch.status === "rejected"
            ) {

                recoveryFilter[
                    "emailDispatch.safeToRelease"
                ] = true;

            } else {

                throw factoryEmailPreviewError(

                    409,

                    "Estado de envio não recuperável."
                );
            }

            // Se outra solicitação mudar o
            // estado para sending antes desta
            // gravação, a liberação falhará.

            const archived = {

                dispatch,

                reason,

                releasedBy:
                    req.currentUser._id,

                releasedAt:
                    now,

                previousRevision:
                    order.revision,

                nextRevision:
                    order.revision + 1
            };

            const updated =
                await FactoryOrder.findOneAndUpdate(

                    recoveryFilter,

                    {

                        $push: {

                            emailDispatchHistory:
                                archived
                        },

                        $unset: {

                            emailDispatch: 1
                        },

                        $inc: {

                            revision: 1
                        },

                        $set: {

                            updatedBy:
                                req.currentUser._id
                        }
                    },

                    {

                        returnDocument: "after",

                        runValidators: true
                    }

                )
                    .select("+emailDispatchHistory")
                    .lean();

            if (!updated) {

                throw factoryEmailPreviewError(

                    409,

                    "A reserva foi alterada durante a recuperação."
                );
            }

            return res.json({

                message:

                    "Reserva liberada. Gere uma nova prévia antes de enviar.",

                storeId:
                    String(req.store._id),

                supplierId:
                    String(req.supplier._id),

                ...serializeFactoryRecovery(updated)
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

module.exports.factoryRecoveryInternals =
    Object.freeze({

        factoryDispatchRecoveryEligibility
    });


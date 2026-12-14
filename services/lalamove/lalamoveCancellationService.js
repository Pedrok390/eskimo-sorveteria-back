"use strict";

const {

    managementAllowed

} = require("./lalamoveManagementPolicy");

const {

    canCancelDelivery

} = require("./lalamoveCancellationPolicy");

const {

    createLalamoveSyncService

} = require("./lalamoveSyncService");

const {

    lalamoveError

} = require("./lalamovePolicy");

function ensure(condition, code, status = 409) {

    if (!condition) {

        throw lalamoveError(code, status);
    }
}

function createLalamoveCancellationService({

    mongoose,

    Order,

    Delivery,

    transport,

    env = process.env

}) {

    ensure(

        typeof transport?.cancelOrder === "function" &&

        typeof transport?.getOrder === "function",

        "LALAMOVE_CANCELLATION_TRANSPORT_INVALID",

        503
    );

    function guard(orderId, storeId) {

        ensure(

            managementAllowed({

                env,

                connection: mongoose.connection,

                orderId,

                storeId
            }),

            "LALAMOVE_CANCELLATION_ENVIRONMENT_BLOCKED",

            503
        );
    }

    async function cancel({

        orderId,

        storeId

    }) {

        guard(orderId, storeId);

        const filter = {

            order: orderId,

            store: storeId,

            provider: "lalamove",

            environment: "test",

            providerAccount:
                env.LALAMOVE_PROVIDER_ACCOUNT
        };

        const session =
            await mongoose.startSession();

        let claimed;

        let alreadyRequested = false;

        try {

            // Nenhuma operacao externa dentro
            // da transacao MongoDB.

            await session.withTransaction(async () => {

                claimed = undefined;

                alreadyRequested = false;

                const delivery = await Delivery.findOne(

                    filter

                ).session(session).lean();

                ensure(

                    delivery,

                    "LALAMOVE_CANCELLATION_NOT_FOUND",

                    404
                );

                const orderFilter = {

                    _id: orderId,

                    store: storeId,

                    client: env.MP_TEST_BUYER_CLIENT_ID,

                    channel: "online",

                    fulfillmentMethod: "delivery",

                    paymentSchemaVersion: 2,

                    paymentEnvironment: "test",

                    "delivery.provider":
                        "lalamove",

                    "delivery.deliveryId":
                        delivery.providerDeliveryId,

                    "delivery.quoteId":
                        delivery.quoteId
                };

                const order = await Order.findOne(

                    orderFilter

                ).session(session).lean();

                ensure(

                    order,

                    "LALAMOVE_CANCELLATION_ORDER_MISMATCH"
                );

                // Uma tentativa anterior nunca
                // pode provocar outro DELETE.

                if (

                    delivery.lalamoveCancellationRequestedAt ||

                    delivery.providerStatus === "CANCELED"

                ) {

                    claimed = delivery;

                    alreadyRequested = true;

                    return;
                }

                ensure(

                    canCancelDelivery({

                        order,

                        delivery
                    }),

                    "LALAMOVE_CANCELLATION_NOT_ALLOWED"
                );

                const requestedAt = new Date();

                claimed = await Delivery.findOneAndUpdate(

                    {

                        ...filter,

                        _id: delivery._id,

                        revision: delivery.revision,

                        status: "registered",

                        providerStatus: "ASSIGNING_DRIVER",

                        lalamoveCancellationRequestedAt: null
                    },

                    {

                        $set: {

                            lalamoveCancellationRequestedAt:
                                requestedAt,

                            status: "needs_review",

                            reviewReason:
                                "lalamove_cancellation_pending"
                        },

                        $inc: {

                            revision: 1
                        }
                    },

                    {

                        session,

                        returnDocument: "after",

                        runValidators: true
                    }
                );

                ensure(

                    claimed,

                    "LALAMOVE_CANCELLATION_CLAIM_CONFLICT"
                );

                const updatedOrder =
                    await Order.findOneAndUpdate(

                        {

                            ...orderFilter,

                            paymentRevision:
                                order.paymentRevision,

                            paymentStatus: "paid",

                            status: "preparing",

                            "stockReservation.status":
                                "consumed",

                            "delivery.status":
                                "pending"
                        },

                        {

                            $set: {

                                "delivery.status":
                                    "delivery_review",

                                "delivery.reviewReason":
                                    "lalamove_cancellation_pending"
                            },

                            $inc: {

                                paymentRevision: 1
                            }
                        },

                        {

                            session,

                            returnDocument: "after",

                            runValidators: true
                        }
                    );

                ensure(

                    updatedOrder,

                    "LALAMOVE_CANCELLATION_ORDER_CONFLICT"
                );

            }, {

                writeConcern: { w: "majority" }
            });

        } finally {

            await session.endSession();
        }

        ensure(

            claimed,

            "LALAMOVE_CANCELLATION_CLAIM_UNCERTAIN"
        );

        if (alreadyRequested) {

            return {

                delivery: claimed,

                alreadyRequested: true
            };
        }

        try {

            guard(orderId, storeId);

            // O transporte consulta a situacao antes
            // de enviar o DELETE e depois consulta
            // novamente para verificar o resultado.

            await transport.cancelOrder({

                providerOrderId:
                    claimed.providerDeliveryId,

                quoteId:
                    claimed.quoteId
            });

            // Consulta adicional para persistir
            // o estado externo mais recente.

            const syncService =
                createLalamoveSyncService({

                    mongoose,

                    Order,

                    Delivery,

                    transport,

                    env
                });

            const updated = await syncService.sync({

                orderId,

                storeId
            });

            return {

                delivery: updated,

                alreadyRequested: false
            };

        } catch {

            // Nao remover a intencao persistida.
            // Nao reenviar DELETE.
            // Nao liberar nova contratacao.
            // A recuperacao sera por consulta GET.

            throw lalamoveError(

                "LALAMOVE_CANCELLATION_REQUIRES_REVIEW",

                503
            );
        }
    }

    return Object.freeze({ cancel });
}

module.exports = {

    createLalamoveCancellationService
};

"use strict";

const {

    managementAllowed

} = require("./lalamoveManagementPolicy");

const {

    deriveSyncResult

} = require("./lalamoveSyncPolicy");

const {

    lalamoveError

} = require("./lalamovePolicy");

function ensure(condition, code, status = 409) {

    if (!condition) {

        throw lalamoveError(
            code,
            status
        );
    }
}

function createLalamoveSyncService({

    mongoose,

    Order,

    Delivery,

    transport,

    env = process.env

}) {

    ensure(

        typeof transport?.getOrder ===
            "function",

        "LALAMOVE_SYNC_TRANSPORT_INVALID",

        503
    );

    function guard(orderId, storeId) {

        ensure(

            managementAllowed({

                env,

                connection:
                    mongoose.connection,

                storeId,

                orderId
            }),

            "LALAMOVE_SYNC_ENVIRONMENT_BLOCKED",

            503
        );
    }

    async function sync({

        orderId,

        storeId

    }) {

        guard(orderId, storeId);

        const filter = {

            order: orderId,

            store: storeId,

            provider: "lalamove",

            providerAccount:
                env.LALAMOVE_PROVIDER_ACCOUNT,

            environment: "test"
        };

        const delivery =
            await Delivery.findOne(
                filter
            ).lean();

        ensure(

            delivery &&

            typeof delivery.providerDeliveryId ===
                "string" &&

            /^[A-Za-z0-9_-]{1,200}$/.test(
                delivery.providerDeliveryId
            ) &&

            [

                "registered",

                "needs_review"

            ].includes(delivery.status),

            "LALAMOVE_SYNC_DELIVERY_NOT_READY"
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

        const order =
            await Order.findOne(
                orderFilter
            ).lean();

        ensure(

            order,

            "LALAMOVE_SYNC_ORDER_MISMATCH"
        );

        guard(orderId, storeId);

        // Consulta externa fora da transacao.
        // Nenhum POST de contratacao.

        const result = await transport.getOrder({

            providerOrderId:
                delivery.providerDeliveryId,

            quoteId:
                delivery.quoteId
        });

        ensure(

            result?.provider === "lalamove" &&

            result.environment === "test" &&

            result.providerOrderId ===
                delivery.providerDeliveryId &&

            result.quoteId ===
                delivery.quoteId,

            "LALAMOVE_SYNC_IDENTITY_MISMATCH"
        );

        guard(orderId, storeId);

        const session =
            await mongoose.startSession();

        let saved;

        try {

            await session.withTransaction(async () => {

                saved = undefined;

                const current =
                    await Delivery.findOne({

                        ...filter,

                        _id: delivery._id,

                        revision: delivery.revision,

                        providerDeliveryId:
                            delivery.providerDeliveryId,

                        quoteId:
                            delivery.quoteId

                    }).session(session).lean();

                // Impedir que uma consulta antiga
                // sobrescreva uma mais recente.

                ensure(

                    current,

                    "LALAMOVE_SYNC_REVISION_CONFLICT"
                );

                const currentOrder =
                    await Order.findOne(

                        orderFilter

                    ).session(session).lean();

                ensure(

                    currentOrder,

                    "LALAMOVE_SYNC_ORDER_MISMATCH"
                );

                const next =
                    deriveSyncResult({

                        delivery: current,

                        order: currentOrder,

                        result
                    });

                const changed =

                    next.providerStatus !==
                        current.providerStatus ||

                    next.deliveryStatus !==
                        current.status ||

                    next.reviewReason !==
                        current.reviewReason;

                const observedAt =
                    new Date();

                const fields = {

                    providerStatus:
                        next.providerStatus,

                    status:
                        next.deliveryStatus,

                    reviewReason:
                        next.reviewReason,

                    courier:

                        next.deliveryStatus === "registered" &&

                        ["ON_GOING", "PICKED_UP"].includes(
                            next.providerStatus
                        )

                            ? result.courier || null

                            : null,

                    lastSyncedAt:
                        observedAt
                };

                if (

                    result.currency === "BRL" &&

                    Number.isSafeInteger(
                        result.feeInCents
                    ) &&

                    result.feeInCents >= 0

                ) {

                    fields.providerFeeInCents =
                        result.feeInCents;
                }

                const update = {

                    $set: fields,

                    $inc: {

                        revision: 1
                    }
                };

                if (changed) {

                    update.$push = {

                        history: {

                            event: "status_changed",

                            providerStatus:
                                next.providerStatus,

                            observedAt,

                            providerUpdatedAt: null
                        }
                    };
                }

                const updated =
                    await Delivery.findOneAndUpdate(

                        {

                            ...filter,

                            _id: current._id,

                            revision: current.revision
                        },

                        update,

                        {

                            session,

                            returnDocument: "after",

                            runValidators: true
                        }
                    );

                ensure(

                    updated,

                    "LALAMOVE_SYNC_REVISION_CONFLICT"
                );

                const updatedOrder =
                    await Order.findOneAndUpdate(

                        {

                            ...orderFilter,

                            paymentRevision:
                                currentOrder.paymentRevision,

                            status:
                                currentOrder.status
                        },

                        {

                            $set: {

                                status:
                                    next.orderStatus,

                                "delivery.status":
                                    next.orderDeliveryStatus,

                                "delivery.reviewReason":
                                    next.reviewReason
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

                    "LALAMOVE_SYNC_ORDER_CONFLICT"
                );

                saved = updated;
            });

            ensure(

                saved,

                "LALAMOVE_SYNC_PERSISTENCE_UNCERTAIN"
            );

            return saved;

        } finally {

            await session.endSession();
        }
    }

    return Object.freeze({ sync });
}

module.exports = {

    createLalamoveSyncService
};

"use strict";

const {

    COLLECTION

} = require("./lalamoveWebhookInbox");

const {

    managementAllowed

} = require("./lalamoveManagementPolicy");

const {

    lalamoveError

} = require("./lalamovePolicy");

const BATCH_SIZE = 100;

function createWebhookProcessor({

    mongoose,

    Delivery,

    monitor,

    env = process.env

}) {

    function guard() {

        if (

            env.LALAMOVE_WEBHOOK_ENABLED !== "true" ||

            env.LALAMOVE_MONITOR_ENABLED !== "true" ||

            !managementAllowed({

                env,

                connection: mongoose.connection,

                orderId:
                    env.LALAMOVE_APPROVAL_ORDER_ID,

                storeId:
                    env.MP_TEST_STORE_ID
            })

        ) {

            throw lalamoveError(

                "LALAMOVE_WEBHOOK_PROCESSOR_BLOCKED",

                503
            );
        }
    }

    async function tick() {

        guard();

        const identity = {

            order:
                env.LALAMOVE_APPROVAL_ORDER_ID,

            store:
                env.MP_TEST_STORE_ID,

            provider: "lalamove",

            environment: "test",

            providerAccount:
                env.LALAMOVE_PROVIDER_ACCOUNT
        };

        const delivery =
            await Delivery.findOne(identity).lean();

        if (

            !delivery ||

            !delivery.providerDeliveryId

        ) {

            return {

                ...(await monitor.tick()),

                eventsProcessed: 0
            };
        }

        const filter = {

            provider: "lalamove",

            environment: "test",

            providerAccount:
                identity.providerAccount,

            order: delivery.order,

            store: delivery.store,

            delivery: delivery._id,

            providerOrderId:
                delivery.providerDeliveryId,

            state: "pending"
        };

        const collection =
            mongoose.connection.db.collection(
                COLLECTION
            );

        // Capturar somente eventos existentes
        // antes da consulta externa.

        const events = await collection.find(

            filter,

            {

                projection: {

                    _id: 1
                },

                readConcern: {

                    level: "majority"
                }
            }

        )
            .sort({

                receivedAt: 1,

                _id: 1
            })
            .limit(BATCH_SIZE)
            .toArray();

        guard();

        // Uma consulta pode reconciliar todo
        // o lote de notificacoes pendentes.

        const result = await monitor.tick();

        if (

            events.length === 0 ||

            ![

                "synchronized",

                "terminal"

            ].includes(result.state)

        ) {

            return {

                ...result,

                eventsProcessed: 0
            };
        }

        guard();

        const current =
            await Delivery.findOne({

                ...identity,

                _id: delivery._id,

                providerDeliveryId:
                    delivery.providerDeliveryId

            }).lean();

        if (!current) {

            throw lalamoveError(

                "LALAMOVE_WEBHOOK_DELIVERY_CHANGED",

                409
            );
        }

        // Se uma consulta falhar, o evento
        // permanece pendente.
        //
        // Consultas concorrentes sao protegidas
        // pela revisao transacional da entrega.

        const updated =
            await collection.updateMany(

                {

                    ...filter,

                    _id: {

                        $in: events.map(event =>
                            event._id
                        )
                    }
                },

                {

                    $set: {

                        state: "processed",

                        processedAt:
                            new Date(),

                        processingResult:
                            result.state
                    },

                    $inc: {

                        attempts: 1
                    }
                },

                {

                    writeConcern: {

                        w: "majority"
                    }
                }
            );

        if (!updated.acknowledged) {

            throw lalamoveError(

                "LALAMOVE_WEBHOOK_PROCESSING_UNCERTAIN",

                503
            );
        }

        return {

            ...result,

            eventsProcessed:
                updated.modifiedCount
        };
    }

    return Object.freeze({ tick });
}

module.exports = {

    createWebhookProcessor
};

"use strict";

const {

    createHash

} = require("node:crypto");

const {

    verifyLalamoveWebhook

} = require("./lalamoveWebhookPolicy");

const {

    managementAllowed

} = require("./lalamoveManagementPolicy");

const {

    lalamoveError

} = require("./lalamovePolicy");

const COLLECTION =
    "lalamovewebhookinbox";

function createLalamoveWebhookInbox({

    mongoose,

    Delivery,

    env = process.env,

    now = Date.now

}) {

    function guard(identity) {

        const allowed =

            env.LALAMOVE_WEBHOOK_ENABLED === "true" &&

            identity.providerAccount ===
                env.LALAMOVE_PROVIDER_ACCOUNT &&

            managementAllowed({

                env,

                connection:
                    mongoose.connection,

                storeId:
                    identity.storeId,

                orderId:
                    identity.orderId
            });

        if (!allowed) {

            throw lalamoveError(

                "LALAMOVE_WEBHOOK_ENVIRONMENT_BLOCKED",

                503
            );
        }
    }

    async function receive(payload) {

        const identity = {

            storeId:
                env.MP_TEST_STORE_ID,

            orderId:
                env.LALAMOVE_APPROVAL_ORDER_ID,

            providerAccount:
                env.LALAMOVE_PROVIDER_ACCOUNT
        };

        guard(identity);

        const event = verifyLalamoveWebhook({

            payload,

            env,

            now: now()
        });

        // Eventos sem pedido identificado nao
        // provocam consultas nem alteracoes.

        if (!event.actionable) {

            return {

                state: "ignored"
            };
        }

        // Aceitar somente entregas ja vinculadas
        // ao pedido autorizado para homologacao.

        const delivery = await Delivery.findOne({

            order: identity.orderId,

            store: identity.storeId,

            provider: "lalamove",

            providerAccount:
                identity.providerAccount,

            environment: "test",

            providerDeliveryId:
                event.providerOrderId

        }).lean();

        if (!delivery) {

            return {

                state: "ignored"
            };
        }

        guard(identity);

        // Nao armazenar telefone, nome, endereco,
        // assinatura, apiKey ou corpo bruto.

        const eventKey = createHash("sha256")

            .update(

                JSON.stringify([

                    identity.providerAccount,

                    identity.storeId,

                    identity.orderId,

                    event.providerOrderId,

                    event.contentHash
                ]),

                "utf8"
            )

            .digest("hex");

        const document = {

            _id: eventKey,

            provider: "lalamove",

            environment: "test",

            providerAccount:
                identity.providerAccount,

            store: delivery.store,

            order: delivery.order,

            delivery: delivery._id,

            providerOrderId:
                event.providerOrderId,

            contentHash:
                event.contentHash,

            receivedAt:
                event.receivedAt,

            state: "pending",

            attempts: 0
        };

        const collection =
            mongoose.connection.db.collection(
                COLLECTION
            );

        try {

            const result = await collection.updateOne(

                {

                    _id: eventKey
                },

                {

                    $setOnInsert: document
                },

                {

                    upsert: true,

                    writeConcern: {

                        w: "majority"
                    }
                }
            );

            if (!result.acknowledged) {

                throw lalamoveError(

                    "LALAMOVE_WEBHOOK_PERSISTENCE_UNCERTAIN",

                    503
                );
            }

            return {

                state:

                    result.upsertedCount === 1

                        ? "persisted"

                        : "duplicate"
            };

        } catch (error) {

            // Uma insercao simultanea pode vencer.
            // Confirmar a existencia antes de
            // considerar o evento duplicado.

            if (error.code === 11000) {

                const existing =
                    await collection.findOne({

                        _id: eventKey,

                        contentHash:
                            event.contentHash

                    }, {

                        readConcern: {

                            level: "majority"
                        }
                    });

                if (existing) {

                    return {

                        state: "duplicate"
                    };
                }
            }

            throw error;
        }
    }

    return Object.freeze({ receive });
}

module.exports = {

    COLLECTION,

    createLalamoveWebhookInbox
};

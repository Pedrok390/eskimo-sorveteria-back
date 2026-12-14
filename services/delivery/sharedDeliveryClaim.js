"use strict";

function deliveryError(
    message,
    code = "DELIVERY_CLAIM_CONFLICT",
    statusCode = 409
) {

    return Object.assign(
        new Error(message),
        { code, statusCode }
    );
}

function validateIdentity(filter) {

    if (

        !filter ||

        !/^[a-f0-9]{24}$/i.test(
            String(filter.order || "")
        ) ||

        !/^[a-f0-9]{24}$/i.test(
            String(filter.store || "")
        ) ||

        !["uber_direct", "ifood", "lalamove"].includes(
            filter.provider
        ) ||

        typeof filter.providerAccount !== "string" ||

        !filter.providerAccount.trim() ||

        filter.environment !== "test"

    ) {

        throw deliveryError(
            "Identificacao da entrega invalida.",
            "DELIVERY_IDENTITY_INVALID",
            400
        );
    }
}

async function findExistingDelivery({

    Delivery,

    filter,

    session

}) {

    validateIdentity(filter);

    // Buscar por pedido, independentemente do
    // prestador utilizado na primeira contratacao.

    let query = Delivery.findOne({

        order: filter.order
    });

    if (session) {

        query = query.session(session);
    }

    const existing = await query;

    if (!existing) {

        return null;
    }

    const sameIdentity = [

        "order",

        "store",

        "provider",

        "providerAccount",

        "environment"

    ].every(key =>

        String(existing[key]) ===
            String(filter[key])
    );

    if (!sameIdentity) {

        throw deliveryError(

            "Este pedido ja possui uma entrega vinculada. " +

            "Nao e permitido contratar outro prestador.",

            "DELIVERY_PROVIDER_CONFLICT"
        );
    }

    return existing;
}

async function reserveSharedDelivery({

    mongoose,

    Order,

    Delivery,

    filter,

    claimFilter,

    quote,

    quoteExpiresAt,

    packageSize,

    externalReference,

    idempotencyKey

}) {

    validateIdentity(filter);

    if (

        String(claimFilter?._id) !==
            String(filter.order) ||

        String(claimFilter?.store) !==
            String(filter.store) ||

        claimFilter["delivery.provider"] !==
            filter.provider ||

        claimFilter.paymentStatus !== "paid" ||

        claimFilter.status !== "preparing" ||

        claimFilter["stockReservation.status"] !==
            "consumed" ||

        claimFilter["delivery.status"] !== "quoted" ||

        claimFilter["delivery.deliveryId"] !== null ||

        claimFilter.channel !== "online" ||

        claimFilter.paymentSchemaVersion !== 2 ||

        claimFilter.paymentEnvironment !== "test" ||

        !Number.isSafeInteger(
            claimFilter.paymentRevision
        ) ||

        claimFilter.paymentRevision < 0

    ) {

        throw deliveryError(

            "Pedido indisponivel para contratacao.",

            "DELIVERY_ORDER_NOT_READY"
        );
    }

    if (

        typeof quote?.quoteId !== "string" ||

        !quote.quoteId ||

        quote.currency !== "BRL" ||

        !Number.isSafeInteger(quote.feeInCents) ||

        quote.feeInCents < 0 ||

        !(quoteExpiresAt instanceof Date) ||

        !Number.isFinite(
            quoteExpiresAt.getTime()
        ) ||

        !["small", "medium", "large", "xlarge"]
            .includes(packageSize) ||

        typeof externalReference !== "string" ||

        !externalReference ||

        typeof idempotencyKey !== "string" ||

        !idempotencyKey

    ) {

        throw deliveryError(
            "Dados da contratacao invalidos.",
            "DELIVERY_QUOTE_INVALID"
        );
    }

    await Delivery.createIndexes();

    const session =
        await mongoose.startSession();

    let result;

    try {

        await session.withTransaction(async () => {

            // Uma transacao pode ser repetida pelo
            // driver MongoDB em caso de conflito.

            result = undefined;

            const previous =
                await findExistingDelivery({

                    Delivery,

                    filter,

                    session
                });

            if (previous) {

                result = {

                    delivery: previous,

                    alreadyExists: true
                };

                return;
            }

            if (

                quoteExpiresAt.getTime() <=
                    Date.now() + 30000

            ) {

                throw deliveryError(
                    "Cotacao expirada antes da contratacao.",
                    "DELIVERY_QUOTE_EXPIRED"
                );
            }

            const claimedOrder =
                await Order.findOneAndUpdate(

                    claimFilter,

                    {

                        $set: {

                            "delivery.quoteId":
                                quote.quoteId,

                            "delivery.quoteExpiresAt":
                                quoteExpiresAt,

                            "delivery.latestQuote": {

                                quoteId:
                                    quote.quoteId,

                                feeInCents:
                                    quote.feeInCents,

                                expiresAt:
                                    quoteExpiresAt,

                                quotedAt:
                                    new Date()
                            },

                            "delivery.status":
                                "dispatching",

                            "delivery.reviewReason":
                                null
                        },

                        $inc: {

                            paymentRevision: 1
                        }
                    },

                    {

                        returnDocument: "after",

                        session,

                        runValidators: true
                    }
                );

            if (!claimedOrder) {

                throw deliveryError(
                    "Pedido alterado durante a contratacao."
                );
            }

            const dispatchStartedAt = new Date();

            const created = await Delivery.create(

                [

                    {

                        ...filter,

                        externalReference,

                        idempotencyKey,

                        quoteId: quote.quoteId,

                        quoteExpiresAt,

                        quotedFeeInCents:
                            quote.feeInCents,

                        currency: "BRL",

                        packageSize,

                        status: "dispatching",

                        dispatchStartedAt,

                        history: [

                            {

                                event: "requested",

                                providerStatus: null,

                                observedAt:
                                    dispatchStartedAt,

                                providerUpdatedAt: null
                            }
                        ]
                    }
                ],

                { session }
            );

            result = {

                delivery: created[0],

                alreadyExists: false
            };
        });

        if (!result) {

            throw deliveryError(
                "Reserva de entrega nao confirmada."
            );
        }

        return result;

    } catch (error) {

        // O indice unico por pedido e a ultima
        // barreira contra contratacoes concorrentes.

        if (error.code === 11000) {

            const previous =
                await findExistingDelivery({

                    Delivery,

                    filter
                });

            if (previous) {

                return {

                    delivery: previous,

                    alreadyExists: true
                };
            }
        }

        throw error;

    } finally {

        await session.endSession();
    }
}

module.exports = {

    findExistingDelivery,

    reserveSharedDelivery
};

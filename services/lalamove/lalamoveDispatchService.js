"use strict";

const {
    randomUUID
} = require("node:crypto");

const {

    findExistingDelivery,

    reserveSharedDelivery

} = require(
    "../delivery/sharedDeliveryClaim"
);

const {

    readDeliverySettings

} = require(
    "../delivery/deliverySettingsPolicy"
);

const {

    validateEnvironment,

    lalamoveError

} = require("./lalamovePolicy");

const {

    prepareLalamoveOrder

} = require("./lalamoveOrderTransport");

const DATABASE =
    "eskimo_approval_test";

const URI =
    "mongodb://127.0.0.1:27017/" + DATABASE;

function ensure(condition, code, status = 409) {

    if (!condition) {

        throw lalamoveError(
            code,
            status
        );
    }
}

function validId(value) {

    return /^[a-f0-9]{24}$/i.test(
        String(value || "")
    );
}

function validProviderId(value) {

    return typeof value === "string" &&

        /^[A-Za-z0-9_-]{1,200}$/.test(value);
}

// =====================================
// AMBIENTE EXCLUSIVO DE HOMOLOGACAO
// =====================================

function guard({

    env,

    connection,

    orderId,

    storeId

}) {

    validateEnvironment(env);

    ensure(

        env.NODE_ENV === "development" &&

        env.APPROVAL_DATABASE === DATABASE &&

        env.MONGODB_URI === URI &&

        connection?.readyState === 1 &&

        connection.name === DATABASE &&

        connection.host === "127.0.0.1" &&

        connection.db?.databaseName === DATABASE &&

        env.PAYMENTS_V2_ENABLED === "true" &&

        env.LALAMOVE_SANDBOX_DISPATCH_ENABLED === "true" &&

        env.LALAMOVE_CHECKOUT_PREVIEW_ENABLED === "false" &&

        validId(orderId) &&

        validId(storeId) &&

        validId(env.MP_TEST_BUYER_CLIENT_ID) &&

        String(storeId) === env.MP_TEST_STORE_ID &&

        String(orderId) === env.LALAMOVE_APPROVAL_ORDER_ID,

        "LALAMOVE_DISPATCH_ENVIRONMENT_BLOCKED",

        503
    );
}

// =====================================
// VALIDACAO DA LOJA
// =====================================

function validateStore(store) {

    ensure(

        store?.active === true,

        "LALAMOVE_STORE_UNAVAILABLE"
    );

    const settings =
        readDeliverySettings(store);

    ensure(

        settings.provider === "lalamove" &&

        settings.enabled === false,

        "LALAMOVE_STORE_CONFIGURATION_INVALID"
    );

    return settings;
}

// =====================================
// SERVICO ORQUESTRADOR
// =====================================

function createLalamoveDispatchService({

    mongoose,

    Order,

    Delivery,

    Store,

    getQuote,

    transport,

    env = process.env

}) {

    ensure(

        typeof getQuote === "function" &&

        typeof transport?.register === "function",

        "LALAMOVE_DISPATCH_DEPENDENCY_INVALID",

        503
    );

    const connection =
        mongoose.connection;

    function validateContext(
        orderId,
        storeId
    ) {

        guard({

            env,

            connection,

            orderId,

            storeId
        });

        ensure(

            typeof env.LALAMOVE_PROVIDER_ACCOUNT === "string" &&

            /^[A-Za-z0-9_-]{1,100}$/.test(
                env.LALAMOVE_PROVIDER_ACCOUNT
            ),

            "LALAMOVE_ACCOUNT_INVALID",

            503
        );
    }

    // =====================================
    // PERSISTIR RESULTADO ATOMICAMENTE
    // =====================================

    async function persistResult({

        reservation,

        result,

        failure

    }) {

        const providerDeliveryId =

            validProviderId(
                result?.providerOrderId
            )

                ? result.providerOrderId

                : validProviderId(
                    failure?.providerOrderId
                )

                    ? failure.providerOrderId

                    : null;

        const recognized =

            result?.providerStatus ===
                "ASSIGNING_DRIVER" &&

            result?.status === "pending";

        const accepted =

            !failure &&

            recognized &&

            providerDeliveryId !== null &&

            result.provider === "lalamove" &&

            result.environment === "test" &&

            result.quoteId === reservation.quoteId &&

            result.currency === "BRL" &&

            result.feeInCents ===
                reservation.quotedFeeInCents &&

            result.reviewRequired === false;

        const reviewReason = accepted

            ? null

            : "lalamove_dispatch_requires_review";

        const providerStatus =

            typeof result?.providerStatus === "string" &&

            /^[A-Z][A-Z0-9_]{0,60}$/.test(
                result.providerStatus
            )

                ? result.providerStatus

                : null;

        const fee =

            Number.isSafeInteger(
                result?.feeInCents
            ) &&

            result.feeInCents >= 0 &&

            result.currency === "BRL"

                ? result.feeInCents

                : null;

        const session =
            await mongoose.startSession();

        let saved;

        try {

            await session.withTransaction(async () => {

                saved = undefined;

                const updated =
                    await Delivery.findOneAndUpdate(

                        {

                            _id: reservation._id,

                            order: reservation.order,

                            store: reservation.store,

                            provider: "lalamove",

                            providerAccount:
                                reservation.providerAccount,

                            environment: "test",

                            status: "dispatching",

                            revision: reservation.revision,

                            providerDeliveryId: null
                        },

                        {

                            $set: {

                                status: accepted

                                    ? "registered"

                                    : "needs_review",

                                providerDeliveryId,

                                providerStatus,

                                providerFeeInCents: fee,

                                reviewReason,

                                lastSyncedAt:
                                    new Date()
                            },

                            $inc: {

                                revision: 1
                            },

                            $push: {

                                history: {

                                    event: "status_changed",

                                    providerStatus,

                                    observedAt:
                                        new Date(),

                                    providerUpdatedAt:
                                        null
                                }
                            }
                        },

                        {

                            session,

                            returnDocument: "after",

                            runValidators: true
                        }
                    );

                ensure(

                    updated,

                    "LALAMOVE_DELIVERY_STATE_CONFLICT"
                );

                const order =
                    await Order.findOneAndUpdate(

                        {

                            _id: reservation.order,

                            store: reservation.store,

                            channel: "online",

                            fulfillmentMethod: "delivery",

                            paymentSchemaVersion: 2,

                            paymentEnvironment: "test",

                            "delivery.provider":
                                "lalamove",

                            "delivery.status":
                                "dispatching",

                            "delivery.quoteId":
                                reservation.quoteId,

                            "delivery.deliveryId":
                                null
                        },

                        {

                            $set: {

                                "delivery.deliveryId":
                                    providerDeliveryId,

                                "delivery.status":

                                    accepted

                                        ? "pending"

                                        : "delivery_review",

                                "delivery.reviewReason":
                                    reviewReason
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

                    order,

                    "LALAMOVE_ORDER_STATE_CONFLICT"
                );

                saved = updated;
            });

            ensure(

                saved,

                "LALAMOVE_PERSISTENCE_NOT_CONFIRMED"
            );

            return saved;

        } finally {

            await session.endSession();
        }
    }

    // =====================================
    // CONTRATAR PEDIDO PAGO
    // =====================================

    async function dispatch({

        orderId,

        storeId

    }) {

        validateContext(

            orderId,

            storeId
        );

        const filter = {

            order: orderId,

            store: storeId,

            provider: "lalamove",

            environment: "test",

            providerAccount:
                env.LALAMOVE_PROVIDER_ACCOUNT
        };

        // Entregas anteriores nunca podem provocar
        // um novo POST, inclusive needs_review.

        const existing =
            await findExistingDelivery({

                Delivery,

                filter
            });

        if (existing) {

            return {

                delivery: existing,

                alreadyExists: true
            };
        }

        const order =
            await Order.findOne({

                _id: orderId,

                store: storeId,

                client:
                    env.MP_TEST_BUYER_CLIENT_ID,

                channel: "online",

                fulfillmentMethod: "delivery",

                status: "preparing",

                paymentSchemaVersion: 2,

                paymentEnvironment: "test",

                paymentStatus: "paid",

                "stockReservation.status":
                    "consumed",

                "delivery.provider":
                    "lalamove",

                "delivery.status":
                    "quoted",

                "delivery.deliveryId":
                    null
            });

        ensure(

            order,

            "LALAMOVE_ORDER_NOT_READY"
        );

        const store =
            await Store.findById(storeId);

        const settings =
            validateStore(store);

        // Cotacao nova, obtida no backend.
        // Nunca usar o preview do navegador.

        const quote = await getQuote({

            store,

            order
        });

        ensure(

            quote?.previewOnly !== true &&

            typeof quote?.quoteId === "string" &&

            !quote.quoteId.startsWith("preview_"),

            "LALAMOVE_PREVIEW_QUOTE_BLOCKED"
        );

        // Nesta fase, bloquear divergencias de frete.
        // Nao cobrar diferencas do cliente.

        ensure(

            typeof order.deliveryFee === "number" &&

            Number.isFinite(order.deliveryFee) &&

            order.deliveryFee >= 0,

            "LALAMOVE_ORDER_FEE_INVALID"
        );

        const paidFee =
            Math.round(order.deliveryFee * 100);

        ensure(

            Number.isSafeInteger(paidFee) &&

            paidFee >= 0 &&

            quote.feeInCents === paidFee,

            "LALAMOVE_FEE_REQUIRES_REVIEW"
        );

        const sender = {

            name: store.name,

            phone: env.LALAMOVE_TEST_SENDER_PHONE
        };

        const recipient = {

            name: order.customer?.name,

            phone: order.customer?.phone
        };

        const quoteExpiresAt =
            new Date(quote.expiresAt);

        // Validar todo o payload antes de
        // alterar qualquer documento no banco.

        prepareLalamoveOrder({

            quote,

            reservation: {

                _id: order._id,

                order: order._id,

                store: order.store,

                provider: "lalamove",

                environment: "test",

                status: "dispatching",

                quoteId: quote.quoteId,

                quotedFeeInCents:
                    quote.feeInCents,

                quoteExpiresAt
            },

            sender,

            recipient
        });

        const currentStore =
            await Store.findById(storeId);

        const currentSettings =
            validateStore(currentStore);

        ensure(

            currentSettings.revision ===
                settings.revision,

            "LALAMOVE_SETTINGS_CHANGED"
        );

        validateContext(

            orderId,

            storeId
        );

        const reservation =
            await reserveSharedDelivery({

                mongoose,

                Order,

                Delivery,

                filter,

                claimFilter: {

                    _id: order._id,

                    store: order.store,

                    client: order.client,

                    channel: "online",

                    fulfillmentMethod: "delivery",

                    status: "preparing",

                    paymentSchemaVersion: 2,

                    paymentEnvironment: "test",

                    paymentStatus: "paid",

                    paymentRevision:
                        order.paymentRevision,

                    deliveryFee:
                        order.deliveryFee,

                    "stockReservation.status":
                        "consumed",

                    "delivery.provider":
                        "lalamove",

                    "delivery.status":
                        "quoted",

                    "delivery.deliveryId":
                        null
                },

                quote,

                quoteExpiresAt,

                packageSize: "small",

                externalReference:

                    "eskimo-delivery:" +

                    String(order._id),

                idempotencyKey:
                    randomUUID()
            });

        if (reservation.alreadyExists) {

            return reservation;
        }

        const persisted =

            await Delivery.findOne({

                _id: reservation.delivery._id,

                ...filter,

                status: "dispatching",

                providerDeliveryId: null
            });

        ensure(

            persisted,

            "LALAMOVE_PERSISTED_RESERVATION_MISSING"
        );

        let result;

        let failure;

        try {

            validateContext(

                orderId,

                storeId
            );

            // Somente o vencedor da reserva
            // transacional pode executar este POST.

            result = await transport.register({

                reservation: persisted,

                quote,

                sender,

                recipient
            });

        } catch (error) {

            failure = error;
        }

        let delivery;

        try {

            delivery = await persistResult({

                reservation: persisted,

                result,

                failure
            });

        } catch (cause) {

            // A reserva permanece no banco.
            // Nunca liberar para novo POST.

            const error = lalamoveError(

                "LALAMOVE_RESULT_PERSISTENCE_UNCERTAIN",

                503
            );

            Object.defineProperty(

                error,

                "cause",

                {

                    value: cause,

                    enumerable: false
                }
            );

            error.providerOrderId =

                validProviderId(
                    result?.providerOrderId
                )

                    ? result.providerOrderId

                    : validProviderId(
                        failure?.providerOrderId
                    )

                        ? failure.providerOrderId

                        : null;

            throw error;
        }

        return {

            delivery,

            alreadyExists: false
        };
    }

    return Object.freeze({
        dispatch
    });
}

module.exports = {

    createLalamoveDispatchService
};

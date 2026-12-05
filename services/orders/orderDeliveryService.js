
const mongoose = require("mongoose");
const { randomUUID } = require("node:crypto");

const Order = require("../../models/orders");
const Store = require("../../models/stores");
const Delivery = require("../../models/deliveries");

const { toCents } = require("../../utils/money");

const {
    createUberQuote
} = require("../uber/uberQuotes");

const {
    validateUberEnvironment,
    buildDeliveryPayload,
    createUberDelivery,
    getUberDelivery
} = require("../uber/uberDeliveries");

// =====================================
// CONSTANTES
// =====================================

const UBER_STATUSES = [
    "pending",
    "pickup",
    "pickup_complete",
    "dropoff",
    "delivered",
    "canceled",
    "returned"
];

const COLLECTED_STATUSES = [
    "pickup_complete",
    "dropoff",
    "delivered"
];

const TERMINAL_STATUSES = [
    "delivered",
    "canceled",
    "returned"
];

const MAX_HISTORY_ENTRIES = 100;

// =====================================
// ERROS E AMBIENTE
// =====================================

function deliveryError(message, statusCode = 409) {
    return Object.assign(
        new Error(message),
        { statusCode }
    );
}

function validateEnvironment(orderId, storeId) {
    const account = validateUberEnvironment();

    if (
        !mongoose.isValidObjectId(orderId) ||
        !mongoose.isValidObjectId(storeId)
    ) {
        throw deliveryError(
            "Identificadores inválidos",
            400
        );
    }

    if (
        String(storeId) !== process.env.MP_TEST_STORE_ID
    ) {
        throw deliveryError(
            "Loja não autorizada para entregas de teste",
            403
        );
    }

    return account;
}

// =====================================
// FILTROS
// =====================================

function orderFilter(orderId, storeId) {
    return {
        _id: orderId,
        store: storeId,
        channel: "online",
        paymentSchemaVersion: 2,
        paymentEnvironment: "test",
        fulfillmentMethod: "delivery"
    };
}

function deliveryFilter(orderId, storeId, account) {
    return {
        order: orderId,
        store: storeId,
        provider: "uber_direct",
        providerAccount: account,
        environment: "test"
    };
}

// =====================================
// NORMALIZAR INFORMAÇÕES
// =====================================

function optionalString(value) {
    return typeof value === "string" && value.trim()
        ? value.trim().slice(0, 200)
        : null;
}

function optionalDate(value) {
    if (!value) return null;

    const date = new Date(value);

    return Number.isFinite(date.getTime())
        ? date
        : null;
}

function normalizeTrackingUrl(value) {
    if (typeof value !== "string") {
        return null;
    }

    try {
        const url = new URL(value);

        const allowedDomain = [
            "uber.com",
            "ubereats.com"
        ].some(domain =>
            url.hostname === domain ||
            url.hostname.endsWith(`.${domain}`)
        );

        if (
            url.protocol !== "https:" ||
            !allowedDomain
        ) {
            return null;
        }

        return value;

    } catch {
        return null;
    }
}

// =====================================
// VALIDAR FOTO DO ENTREGADOR
// =====================================

function normalizeCourierPhoto(value) {
    if (
        typeof value !== "string" ||
        !value.trim() ||
        value.length > 4096
    ) {
        return null;
    }

    try {
        const url = new URL(value);

        const allowedDomains = [
            "uber.com",
            "ubereats.com",
            "uberinternal.com"
        ];

        const allowedDomain = allowedDomains.some(
            domain =>
                url.hostname === domain ||
                url.hostname.endsWith(`.${domain}`)
        );

        // CDN utilizado nos exemplos oficiais da Uber.

        const allowedCdn =
            url.hostname ===
                "d1w2poirtb3as9.cloudfront.net";

        if (
            url.protocol !== "https:" ||
            url.username ||
            url.password ||
            url.port ||
            (!allowedDomain && !allowedCdn)
        ) {
            return null;
        }

        return url.href;

    } catch {
        return null;
    }
}

// =====================================
// IDENTIFICAÇÃO DO ENTREGADOR
// =====================================

function normalizeCourier(courier) {
    if (
        !courier ||
        typeof courier !== "object"
    ) {
        return null;
    }

    const normalized = {
        name:
            optionalString(courier.name),

        photoUrl:
            normalizeCourierPhoto(courier.img_href),

        vehicleLicensePlate:
            optionalString(
                courier.vehicle_license_plate
            ),

        vehicleType:
            optionalString(courier.vehicle_type),

        vehicleMake:
            optionalString(courier.vehicle_make),

        vehicleModel:
            optionalString(courier.vehicle_model),

        vehicleColor:
            optionalString(courier.vehicle_color)
    };

    if (!Object.values(normalized).some(Boolean)) {
        return null;
    }

    return {
        ...normalized,
        observedAt: new Date()
    };
}

// =====================================
// HISTÓRICO DA ENTREGA
// =====================================

function appendHistoryEvent(delivery, event) {
    if (!Array.isArray(delivery.history)) {
        delivery.history = [];
    }

    delivery.history.push(event);

    // Limitar o crescimento do documento.

    if (
        delivery.history.length > MAX_HISTORY_ENTRIES
    ) {
        delivery.history.splice(
            0,
            delivery.history.length - MAX_HISTORY_ENTRIES
        );
    }
}

function registerDeliveryHistory({
    delivery,
    incomingStatus,
    incomingDate,
    courierImminent
}) {
    if (!UBER_STATUSES.includes(incomingStatus)) {
        return;
    }

    const history = delivery.history || [];

    const lastStatusEvent = [...history]
        .reverse()
        .find(
            item => item.event === "status_changed"
        );

    const observedAt = new Date();

    // Registrar apenas quando houver uma nova etapa.

    if (
        !lastStatusEvent ||
        lastStatusEvent.providerStatus !==
            incomingStatus
    ) {
        appendHistoryEvent(delivery, {
            event: "status_changed",
            providerStatus: incomingStatus,
            observedAt,
            providerUpdatedAt: incomingDate || null
        });
    }

    // Registrar proximidade sem gerar duplicações.

    if (courierImminent !== true) {
        return;
    }

    let proximityEvent = null;

    if (incomingStatus === "pickup") {
        proximityEvent = "courier_near_pickup";
    }

    if (
        ["pickup_complete", "dropoff"]
            .includes(incomingStatus)
    ) {
        proximityEvent = "courier_near_dropoff";
    }

    if (!proximityEvent) {
        return;
    }

    const alreadyRegistered =
        delivery.history.some(
            item => item.event === proximityEvent
        );

    if (!alreadyRegistered) {
        appendHistoryEvent(delivery, {
            event: proximityEvent,
            providerStatus: incomingStatus,
            observedAt,
            providerUpdatedAt: incomingDate || null
        });
    }
}

// =====================================
// SINCRONIZAR RESULTADO DA UBER
// =====================================

async function applyUberDeliveryResult({
    deliveryId,
    expectedRevision,
    providerResult
}) {
    const session =
        await mongoose.startSession();

    let result;

    try {
        await session.withTransaction(async () => {

            const delivery =
                await Delivery.findById(
                    deliveryId
                ).session(session);

            if (!delivery) {
                throw deliveryError(
                    "Entrega não encontrada",
                    404
                );
            }

            if (
                delivery.revision !== expectedRevision
            ) {
                throw deliveryError(
                    "Entrega atualizada por outra operação"
                );
            }

            const account = validateEnvironment(
                delivery.order,
                delivery.store
            );

            if (
                delivery.provider !== "uber_direct" ||
                delivery.providerAccount !== account ||
                delivery.environment !== "test"
            ) {
                throw deliveryError(
                    "Entrega incompatível"
                );
            }

            // VALIDAR IDENTIDADE

            if (
                providerResult?.live_mode !== false ||

                typeof providerResult.id !== "string" ||

                !/^del_[a-zA-Z0-9_-]+$/.test(
                    providerResult.id
                ) ||

                providerResult.external_id !==
                    delivery.externalReference ||

                (
                    delivery.providerDeliveryId &&
                    delivery.providerDeliveryId !==
                        providerResult.id
                )
            ) {
                throw deliveryError(
                    "Identidade da entrega incompatível"
                );
            }

            const incomingDate =
                optionalDate(providerResult.updated);

            // IGNORAR RESULTADOS ANTIGOS

            if (
                incomingDate &&
                delivery.providerUpdatedAt &&
                incomingDate < delivery.providerUpdatedAt
            ) {
                result = delivery;
                return;
            }

            // BLOQUEAR ALTERAÇÕES CONCORRENTES

            const order =
                await Order.findOneAndUpdate(
                    orderFilter(
                        delivery.order,
                        delivery.store
                    ),
                    {
                        $inc: {
                            paymentRevision: 1
                        }
                    },
                    {
                        returnDocument: "after",
                        session
                    }
                );

            if (!order) {
                throw deliveryError(
                    "Pedido da entrega não encontrado"
                );
            }

            if (
                order.delivery.deliveryId &&
                order.delivery.deliveryId !==
                    providerResult.id
            ) {
                throw deliveryError(
                    "Pedido vinculado a outra entrega"
                );
            }

            const previousStatus =
                delivery.providerStatus;

            const incomingStatus =
                providerResult.status;

            const fee =
                providerResult.fee;

            const validFee =
                Number.isSafeInteger(fee) &&
                fee >= 0;

            const currency = String(
                providerResult.currency || ""
            ).toUpperCase();

            let reviewReason = null;

            // PRESERVAR PENDÊNCIAS ANTERIORES

            if (
                delivery.status === "needs_review" &&
                delivery.reviewReason !==
                    "dispatch_result_unknown"
            ) {
                reviewReason =
                    delivery.reviewReason ||
                    "previous_delivery_review";
            }

            if (
                !UBER_STATUSES.includes(incomingStatus)
            ) {
                reviewReason =
                    "unsupported_provider_status";
            }

            // VALIDAR FRETE

            if (
                !validFee ||
                currency !== delivery.currency
            ) {
                reviewReason =
                    "invalid_delivery_fee";
            }

            if (
                providerResult.quote_id &&
                providerResult.quote_id !== delivery.quoteId
            ) {
                reviewReason =
                    "delivery_quote_mismatch";
            }

            // VALIDAR PAGAMENTO E ESTOQUE

            if (
                order.paymentStatus !== "paid" ||
                order.stockReservation?.status !==
                    "consumed"
            ) {
                reviewReason =
                    "order_financial_review";
            }

            if (
                ![
                    "preparing",
                    "out_for_delivery",
                    "completed"
                ].includes(order.status)
            ) {
                reviewReason =
                    "order_operational_review";
            }

            // IMPEDIR REGRESSÃO INCONSISTENTE

            if (
                TERMINAL_STATUSES.includes(previousStatus) &&
                incomingStatus !== previousStatus
            ) {
                reviewReason =
                    "delivery_status_conflict";
            }

            if (
                COLLECTED_STATUSES.includes(previousStatus) &&
                ["pending", "pickup"].includes(
                    incomingStatus
                )
            ) {
                reviewReason =
                    "delivery_status_regression";
            }

            if (
                previousStatus === "dropoff" &&
                incomingStatus === "pickup_complete"
            ) {
                reviewReason =
                    "delivery_status_regression";
            }

            // =====================================
            // REGISTRAR HISTÓRICO
            // =====================================

            // Registrar apenas estados observados e
            // sem inconsistências identificadas.

            if (!reviewReason) {
                registerDeliveryHistory({
                    delivery,
                    incomingStatus,
                    incomingDate,
                    courierImminent:
                        providerResult.courier_imminent
                });
            }

            if (
                ["canceled", "returned"].includes(
                    incomingStatus
                )
            ) {
                reviewReason =
                    "delivery_" + incomingStatus;
            }

            // =====================================
            // REGISTRAR INFORMAÇÕES DA UBER
            // =====================================

            delivery.providerDeliveryId =
                providerResult.id;

            delivery.providerStatus =
                incomingStatus || null;

            // Nunca alterar o frete pago pelo cliente.

            if (
                validFee &&
                currency === delivery.currency
            ) {
                delivery.providerFeeInCents =
                    fee;
            }

            delivery.trackingUrl =
                normalizeTrackingUrl(
                    providerResult.tracking_url
                ) ||
                delivery.trackingUrl;

            delivery.pickupEta =
                optionalDate(
                    providerResult.pickup_eta
                );

            delivery.dropoffEta =
                optionalDate(
                    providerResult.dropoff_eta
                );

            delivery.courierImminent =
                providerResult.courier_imminent === true;

            // =====================================
            // ENTREGADOR E FOTO
            // =====================================

            const courier =
                normalizeCourier(
                    providerResult.courier
                );

            const terminalDelivery =
                TERMINAL_STATUSES.includes(
                    incomingStatus
                );

            if (
                courier &&
                incomingStatus !== "pending"
            ) {
                delivery.lastCourier = courier;
            }

            delivery.courier =
                terminalDelivery ||
                incomingStatus === "pending"
                    ? null
                    : courier;

            if (incomingDate) {
                delivery.providerUpdatedAt =
                    incomingDate;
            }

            delivery.lastSyncedAt = new Date();

            delivery.revision += 1;

            order.delivery.deliveryId =
                providerResult.id;

            // =====================================
            // TRATAR PENDÊNCIAS
            // =====================================

            if (reviewReason) {
                delivery.status =
                    "needs_review";

                delivery.reviewReason =
                    reviewReason;

                order.delivery.status =
                    "delivery_review";

                order.delivery.reviewReason =
                    reviewReason;

            } else {
                delivery.status =
                    "registered";

                delivery.reviewReason =
                    null;

                order.delivery.status =
                    incomingStatus;

                order.delivery.reviewReason =
                    null;

                // ATUALIZAR STATUS OPERACIONAL

                if (
                    COLLECTED_STATUSES.includes(
                        incomingStatus
                    ) &&
                    order.status === "preparing"
                ) {
                    order.status =
                        "out_for_delivery";
                }

                if (
                    incomingStatus === "delivered" &&
                    order.status === "out_for_delivery"
                ) {
                    order.status =
                        "completed";
                }
            }

            await delivery.save({ session });

            await order.save({ session });

            result = delivery;
        });

        return result;

    } finally {
        await session.endSession();
    }
}

// =====================================
// MARCAR CONTRATAÇÃO NÃO CONFIRMADA
// =====================================

async function markUnknownDispatch(delivery) {
    const session =
        await mongoose.startSession();

    try {
        await session.withTransaction(async () => {

            const order =
                await Order.findOneAndUpdate(
                    {
                        ...orderFilter(
                            delivery.order,
                            delivery.store
                        ),

                        "delivery.status":
                            "dispatching",

                        "delivery.deliveryId":
                            null
                    },
                    {
                        $inc: {
                            paymentRevision: 1
                        }
                    },
                    {
                        returnDocument: "after",
                        session
                    }
                );

            if (!order) return;

            const updated =
                await Delivery.findOneAndUpdate(
                    {
                        _id: delivery._id,

                        status: "dispatching",

                        providerDeliveryId: null,

                        revision: delivery.revision
                    },
                    {
                        $set: {
                            status: "needs_review",

                            reviewReason:
                                "dispatch_result_unknown"
                        },

                        $inc: {
                            revision: 1
                        }
                    },
                    {
                        returnDocument: "after",
                        session
                    }
                );

            if (!updated) {
                throw deliveryError(
                    "Entrega alterada durante recuperação"
                );
            }

            order.delivery.status =
                "delivery_review";

            order.delivery.reviewReason =
                "dispatch_result_unknown";

            await order.save({ session });
        });

    } finally {
        await session.endSession();
    }
}

// =====================================
// SOLICITAR ENTREGA
// =====================================

async function dispatchOrderDelivery({
    orderId,
    storeId,
    packageSize
}) {
    const account =
        validateEnvironment(orderId, storeId);

    const filter =
        deliveryFilter(
            orderId,
            storeId,
            account
        );

    await Delivery.createIndexes();

    // IMPEDIR CONTRATAÇÃO DUPLICADA

    const existing =
        await Delivery.findOne(filter);

    if (existing) {
        return existing;
    }

    const order =
        await Order.findOne({
            ...orderFilter(orderId, storeId),

            status: "preparing",

            paymentStatus: "paid",

            "stockReservation.status":
                "consumed",

            "delivery.provider":
                "uber_direct",

            "delivery.status":
                "quoted",

            "delivery.deliveryId":
                null
        });

    if (!order) {
        throw deliveryError(
            "Pedido indisponível para entrega"
        );
    }

    const store =
        await Store.findOne({
            _id: storeId,
            active: true
        });

    if (!store) {
        throw deliveryError(
            "Loja indisponível",
            404
        );
    }

    // =====================================
    // SOLICITAR NOVA COTAÇÃO
    // =====================================

    const quote =
        await createUberQuote({
            storeId,

            dropoffAddress:
                order.customer.address.toObject()
        });

    const quoteExpiresAt =
        new Date(quote.expiresAt);

    if (
        !quote.quoteId ||

        quote.currency !== "BRL" ||

        !Number.isSafeInteger(quote.feeInCents) ||

        quote.feeInCents < 0 ||

        !Number.isFinite(
            quoteExpiresAt.getTime()
        ) ||

        quoteExpiresAt.getTime() <=
            Date.now() + 60000
    ) {
        throw deliveryError(
            "Nova cotação inválida"
        );
    }

    // =====================================
    // DIFERENÇA DE FRETE
    // =====================================

    const originalFeeInCents =
        toCents(order.deliveryFee);

    const differenceInCents =
        quote.feeInCents - originalFeeInCents;

    if (differenceInCents !== 0) {
        console.log(
            "Diferença de frete assumida pela operação",
            {
                orderId: String(order._id),

                originalFeeInCents,

                quotedFeeInCents:
                    quote.feeInCents,

                differenceInCents
            }
        );
    }

    // Não alterar o valor pago pelo cliente.

    const claimFilter = {
        ...orderFilter(orderId, storeId),

        status: "preparing",

        paymentStatus: "paid",

        paymentRevision:
            order.paymentRevision,

        "stockReservation.status":
            "consumed",

        "delivery.provider":
            "uber_direct",

        "delivery.status":
            "quoted",

        "delivery.deliveryId":
            null
    };

    const externalReference =
        `eskimo-delivery:${order._id}`;

    const idempotencyKey =
        randomUUID();

    const payload =
        buildDeliveryPayload({
            order,
            store,
            quote,
            packageSize,
            idempotencyKey,
            externalReference
        });

    const session =
        await mongoose.startSession();

    let delivery;

    let alreadyExists = false;

    try {
        await session.withTransaction(async () => {

            alreadyExists = false;

            const previous =
                await Delivery.findOne(
                    filter
                ).session(session);

            if (previous) {
                delivery = previous;
                alreadyExists = true;
                return;
            }

            if (
                quoteExpiresAt.getTime() <=
                    Date.now() + 30000
            ) {
                throw deliveryError(
                    "Cotação expirada antes da contratação"
                );
            }

            // RESERVAR DIREITO DE CONTRATAR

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
                                quoteId: quote.quoteId,
                                feeInCents: quote.feeInCents,
                                expiresAt: quoteExpiresAt,
                                quotedAt: new Date()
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
                    "Pedido alterado durante a contratação"
                );
            }

            const dispatchStartedAt =
                new Date();

            // =====================================
            // REGISTRAR ENTREGA ANTES DO ENVIO
            // =====================================

            const created =
                await Delivery.create(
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

                                    providerUpdatedAt:
                                        null
                                }
                            ]
                        }
                    ],
                    { session }
                );

            delivery = created[0];
        });

    } finally {
        await session.endSession();
    }

    if (alreadyExists) {
        return delivery;
    }

    // =====================================
    // CONTRATAR UBER FORA DA TRANSAÇÃO
    // =====================================

    try {
        if (
            quoteExpiresAt.getTime() <= Date.now()
        ) {
            throw deliveryError(
                "Cotação expirada"
            );
        }

        const providerResult =
            await createUberDelivery(payload);

        return await applyUberDeliveryResult({
            deliveryId:
                delivery._id,

            expectedRevision:
                delivery.revision,

            providerResult
        });

    } catch (error) {

        // A entrega pode ter sido criada mesmo
        // que a resposta não tenha chegado.

        try {
            await markUnknownDispatch(delivery);

        } catch (markError) {
            console.error(
                "Falha ao registrar pendência de entrega",
                {
                    deliveryId: String(delivery._id),
                    errorName: markError.name
                }
            );
        }

        console.error(
            "Contratação de entrega não confirmada",
            {
                deliveryId: String(delivery._id),

                errorName: error.name,

                providerStatus:
                    error.providerStatus || null
            }
        );

        throw deliveryError(
            "Não foi possível confirmar a contratação. " +
            "Verifique a entrega antes de solicitar outra.",
            503
        );
    }
}

// =====================================
// SINCRONIZAR ENTREGA
// =====================================

async function syncOrderDelivery({
    orderId,
    storeId
}) {
    const account =
        validateEnvironment(orderId, storeId);

    const delivery =
        await Delivery.findOne(
            deliveryFilter(
                orderId,
                storeId,
                account
            )
        );

    if (!delivery) {
        throw deliveryError(
            "Entrega não encontrada",
            404
        );
    }

    if (!delivery.providerDeliveryId) {
        throw deliveryError(
            "Entrega precisa ser recuperada"
        );
    }

    const providerResult =
        await getUberDelivery(
            delivery.providerDeliveryId
        );

    return applyUberDeliveryResult({
        deliveryId:
            delivery._id,

        expectedRevision:
            delivery.revision,

        providerResult
    });
}

// =====================================
// RECUPERAR ENTREGA
// =====================================

async function recoverOrderDelivery({
    orderId,
    storeId,
    providerDeliveryId
}) {
    const account =
        validateEnvironment(orderId, storeId);

    const delivery =
        await Delivery.findOne(
            deliveryFilter(
                orderId,
                storeId,
                account
            )
        );

    if (!delivery) {
        throw deliveryError(
            "Entrega não encontrada",
            404
        );
    }

    if (
        delivery.providerDeliveryId &&
        delivery.providerDeliveryId !==
            providerDeliveryId
    ) {
        throw deliveryError(
            "Entrega já possui outro identificador"
        );
    }

    const providerResult =
        await getUberDelivery(
            providerDeliveryId
        );

    return applyUberDeliveryResult({
        deliveryId:
            delivery._id,

        expectedRevision:
            delivery.revision,

        providerResult
    });
}

module.exports = {
    dispatchOrderDelivery,
    syncOrderDelivery,
    recoverOrderDelivery
};

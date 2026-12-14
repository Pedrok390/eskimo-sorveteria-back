
const mongoose = require("mongoose");

const Order = require("../models/orders");
const User = require("../models/users");
const Store = require("../models/stores");
const Delivery = require("../models/deliveries");

const {
    validateUberEnvironment
} = require("../services/uber/uberDeliveries");

const {
    dispatchOrderDelivery,
    syncOrderDelivery,
    recoverOrderDelivery
} = require("../services/orders/orderDeliveryService");

const OPERATIONAL_STATUSES = [
    "confirmed",
    "preparing",
    "out_for_delivery",
    "completed"
];

const REVIEW_DELIVERY_STATUSES = [
    "quote_review",
    "delivery_review"
];

const REVIEW_PAYMENT_STATUSES = [
    "needs_review",
    "partially_paid",
    "partially_refunded",
    "refunded"
];

const TERMINAL_DELIVERY_STATUSES = [
    "delivered",
    "canceled",
    "returned"
];

const HISTORY_EVENTS = [
    "requested",
    "status_changed",
    "courier_near_pickup",
    "courier_near_dropoff"
];

// =====================================
// ERROS
// =====================================

function orderError(message, statusCode = 409) {
    return Object.assign(
        new Error(message),
        { statusCode }
    );
}

function handleError(error, res, next) {
    if (
        [400, 401, 403, 404, 409, 502, 503]
            .includes(error.statusCode)
    ) {
        return res.status(error.statusCode).send({
            message: error.message
        });
    }

    return next(error);
}

// =====================================
// AUTORIZAÇÃO
// =====================================

async function getAuthorizedStore(req) {
    const userId = req.user?._id;
    const storeId = process.env.MP_TEST_STORE_ID;

    if (!mongoose.isValidObjectId(userId)) {
        throw orderError(
            "Usuário não autenticado",
            401
        );
    }

    if (!mongoose.isValidObjectId(storeId)) {
        throw orderError(
            "Loja de teste não configurada",
            503
        );
    }

    const user = await User.findOne({
        _id: userId,
        active: true
    });

    if (!user) {
        throw orderError(
            "Usuário sem acesso",
            403
        );
    }

    const store = await Store.findOne({
        _id: storeId,
        active: true
    });

    if (!store) {
        throw orderError(
            "Loja não encontrada ou inativa",
            404
        );
    }

    const authorized =
        (
            user.role === "owner" &&
            (store.owners || []).some(
                ownerId =>
                    String(ownerId) === String(user._id)
            )
        ) ||
        (
            user.role === "employee" &&
            String(user.store) === String(store._id)
        );

    if (!authorized) {
        throw orderError(
            "Você não possui acesso a esta loja",
            403
        );
    }

    return { store, user };
}

function validateOrderId(orderId) {
    if (!mongoose.isValidObjectId(orderId)) {
        throw orderError(
            "Identificador do pedido inválido",
            400
        );
    }
}

function buildOrderFilter(storeId) {
    return {
        store: storeId,
        channel: "online",
        paymentSchemaVersion: 2,
        paymentEnvironment: "test"
    };
}

function deliveryOperationsEnabled() {
    try {
        validateUberEnvironment();
        return true;
    } catch {
        return false;
    }
}

// =====================================
// SERIALIZAR ITENS
// =====================================

function serializeItems(items = []) {
    return items.map(item => ({
        _id: String(item._id),
        name: item.name,
        category: item.category,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        subtotal: item.subtotal
    }));
}

// =====================================
// HISTÓRICO DO CLIENTE
// =====================================

const {

    readCustomerOrderHistory

} = require(
    "../services/orders/customerOrderHistory"
);

module.exports.getCustomerOrderHistory =
    async (req, res, next) => {

        try {

            res.set("Cache-Control", "no-store");

            const orders =
                await readCustomerOrderHistory({

                    Order,

                    Delivery,

                    clientId: req.client?._id
                });

            return res.send(orders);

        } catch (error) {

            return handleError(error, res, next);
        }
    };

// =====================================
// VALIDAR FOTO DO ENTREGADOR
// =====================================

function serializeCourierPhoto(value) {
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
// SERIALIZAR ENTREGADOR
// =====================================

function serializeCourier(courier) {
    if (!courier) return null;

    return {
        name:
            courier.name || null,

        photoUrl:
            serializeCourierPhoto(courier.photoUrl),

        vehicleLicensePlate:
            courier.vehicleLicensePlate || null,

        vehicleType:
            courier.vehicleType || null,

        vehicleMake:
            courier.vehicleMake || null,

        vehicleModel:
            courier.vehicleModel || null,

        vehicleColor:
            courier.vehicleColor || null,

        observedAt:
            courier.observedAt || null
    };
}

// =====================================
// SERIALIZAR HISTÓRICO DA ENTREGA
// =====================================

function serializeDeliveryHistory(history) {
    if (!Array.isArray(history)) {
        return [];
    }

    return history
        .filter(item =>
            item &&
            HISTORY_EVENTS.includes(item.event) &&
            item.observedAt &&
            Number.isFinite(
                new Date(item.observedAt).getTime()
            )
        )
        .slice(-100)
        .map(item => ({
            event: item.event,

            providerStatus:
                item.providerStatus || null,

            observedAt:
                item.observedAt,

            providerUpdatedAt:
                item.providerUpdatedAt || null
        }));
}

// =====================================
// SERIALIZAR ENTREGA
// =====================================

function serializeDelivery(delivery) {
    if (!delivery) return null;

    const terminal = TERMINAL_DELIVERY_STATUSES.includes(
        delivery.providerStatus
    );

    const dispatchStalled = Boolean(
        delivery.status === "dispatching" &&
        !delivery.providerDeliveryId &&
        delivery.dispatchStartedAt &&
        Date.now() -
            new Date(
                delivery.dispatchStartedAt
            ).getTime() > 120000
    );

    return {
        status:
            delivery.status,

        provider:
            delivery.provider,

        providerStatus:
            delivery.providerStatus || null,

        providerDeliveryId:
            delivery.providerDeliveryId || null,

        packageSize:
            delivery.packageSize,

        trackingUrl:
            delivery.trackingUrl || null,

        courier: terminal
            ? null
            : serializeCourier(delivery.courier),

        lastCourier: terminal
            ? serializeCourier(delivery.lastCourier)
            : null,

        courierImminent:
            delivery.courierImminent === true,

        pickupEta:
            delivery.pickupEta || null,

        dropoffEta:
            delivery.dropoffEta || null,

        history:
            serializeDeliveryHistory(delivery.history),

        lastSyncedAt:
            delivery.lastSyncedAt || null,

        reviewReason:
            delivery.reviewReason || null,

        dispatchStalled,

        canSync: Boolean(
            delivery.providerDeliveryId &&
            !terminal
        )
    };
}

// =====================================
// PEDIDOS EM ANÁLISE
// =====================================

function requiresReview(order, delivery) {
    return Boolean(
        REVIEW_PAYMENT_STATUSES.includes(
            order.paymentStatus
        ) ||
        REVIEW_DELIVERY_STATUSES.includes(
            order.delivery?.status
        ) ||
        (
            order.paymentStatus === "paid" &&
            !OPERATIONAL_STATUSES.includes(order.status)
        ) ||
        (
            order.paymentStatus === "paid" &&
            order.stockReservation?.status !== "consumed"
        ) ||
        delivery?.status === "needs_review" ||
        delivery?.dispatchStalled ||
        (
            order.delivery?.deliveryId &&
            !delivery
        )
    );
}

// =====================================
// SERIALIZAR PEDIDO
// =====================================

function serializeManagementOrder(order, delivery) {
    const address =
        order.customer?.address || {};

    const serializedDelivery =
        serializeDelivery(delivery);

    return {
        _id: String(order._id),

        status:
            order.status,

        paymentStatus:
            order.paymentStatus,

        paymentEnvironment:
            order.paymentEnvironment,

        stockReservationStatus:
            order.stockReservation?.status || null,

        createdAt:
            order.createdAt,

        paidAt:
            order.paidAt || null,

        customer: {
            name:
                order.customer?.name || "",

            phone:
                order.customer?.phone || "",

            address: {
                street: address.street || "",
                number: address.number || "",
                complement: address.complement || "",
                neighborhood: address.neighborhood || "",
                city: address.city || "",
                state: address.state || "",
                zipCode: address.zipCode || "",
                reference: address.reference || ""
            }
        },

        items:
            serializeItems(order.items),

        subtotal:
            order.subtotal,

        deliveryFee:
            order.deliveryFee,

        serviceFee:
            order.serviceFee?.amount || 0,

        total:
            order.total,

        fulfillmentMethod:
            order.fulfillmentMethod || null,

        deliveryStatus:
            order.delivery?.status || null,

        reviewReason:
            order.delivery?.reviewReason || null,

        latestDeliveryFee:
            Number.isSafeInteger(
                order.delivery?.latestQuote?.feeInCents
            )
                ? order.delivery.latestQuote.feeInCents / 100
                : null,

        delivery:
            serializedDelivery,

        needsReview:
            requiresReview(order, serializedDelivery),

        deliveryProvider:
            order.delivery?.provider || null,

        canRequestDelivery: Boolean(
            order.status === "preparing" &&
            order.paymentStatus === "paid" &&
            order.stockReservation?.status === "consumed" &&
            order.fulfillmentMethod === "delivery" &&
            order.delivery?.provider === "uber_direct" &&
            order.delivery?.status === "quoted" &&
            !order.delivery?.deliveryId &&
            !serializedDelivery
        )
    };
}

// =====================================
// LISTAR PEDIDOS ONLINE
// =====================================

module.exports.getOnlineManagementOrders =
    async (req, res, next) => {
        try {
            const { store, user } =
                await getAuthorizedStore(req);

            const baseFilter =
                buildOrderFilter(store._id);

            const fields =
                "_id status paymentStatus paymentEnvironment " +
                "stockReservation.status createdAt paidAt " +
                "customer.name customer.phone customer.address " +
                "items subtotal deliveryFee serviceFee.amount total " +
                "fulfillmentMethod delivery";

            // PEDIDOS ATIVOS E COM PENDÊNCIAS

            const activeOrders = await Order.find({
                ...baseFilter,

                $or: [
                    {
                        status: {
                            $in: [
                                "confirmed",
                                "preparing",
                                "out_for_delivery"
                            ]
                        },

                        paymentStatus: "paid"
                    },
                    {
                        paymentStatus: {
                            $in: REVIEW_PAYMENT_STATUSES
                        }
                    },
                    {
                        paymentStatus: "paid",

                        status: {
                            $nin: OPERATIONAL_STATUSES
                        }
                    },
                    {
                        paymentStatus: "paid",

                        "stockReservation.status": {
                            $ne: "consumed"
                        }
                    },
                    {
                        "delivery.status": {
                            $in: REVIEW_DELIVERY_STATUSES
                        }
                    }
                ]
            })
                .select(fields)
                .sort({ createdAt: -1 })
                .limit(200)
                .lean();

            // HISTÓRICO DE PEDIDOS CONCLUÍDOS

            const completedOrders = await Order.find({
                ...baseFilter,

                status: "completed",

                paymentStatus: "paid",

                "stockReservation.status": "consumed",

                "delivery.status": {
                    $nin: REVIEW_DELIVERY_STATUSES
                }
            })
                .select(fields)
                .sort({ createdAt: -1 })
                .limit(100)
                .lean();

            const ordersById = new Map();

            for (const order of [
                ...completedOrders,
                ...activeOrders
            ]) {
                ordersById.set(
                    String(order._id),
                    order
                );
            }

            const orders =
                [...ordersById.values()];

            // BUSCAR ENTREGAS EM UMA ÚNICA CONSULTA

            const deliveries = await Delivery.find({
                order: {
                    $in: orders.map(order => order._id)
                },

                store: store._id,

                environment: "test",

                $or: [

                    {

                        provider: "uber_direct",

                        providerAccount:
                            process.env.UBER_TEST_CUSTOMER_ID || ""
                    },

                    {

                        provider: "lalamove",

                        providerAccount:
                            process.env.LALAMOVE_PROVIDER_ACCOUNT || ""
                    }
                ]
            })
                .select(
                    "order status provider providerStatus " +
                    "providerDeliveryId packageSize trackingUrl " +
                    "courier lastCourier courierImminent " +
                    "pickupEta dropoffEta history lastSyncedAt " +
                    "reviewReason dispatchStartedAt"
                )
                .lean();

            const deliveryByOrder = new Map(
                deliveries.map(delivery => [
                    String(delivery.order),
                    delivery
                ])
            );

            const serialized = orders.map(order =>
                serializeManagementOrder(
                    order,
                    deliveryByOrder.get(String(order._id))
                )
            );

            const operationalOrders = serialized.filter(
                order =>
                    !order.needsReview &&
                    order.paymentStatus === "paid" &&
                    order.stockReservationStatus === "consumed" &&
                    OPERATIONAL_STATUSES.includes(order.status)
            );

            const reviewOrders = serialized.filter(
                order => order.needsReview
            );

            res.set("Cache-Control", "no-store");

            return res.send({
                store: {
                    _id: String(store._id),
                    name: store.name
                },

                environment: "test",

                canPrepare:
                    process.env.PAYMENTS_V2_ENABLED === "true",

                canDispatch:
                    deliveryOperationsEnabled(),

                canRecover:
                    user.role === "owner" &&
                    deliveryOperationsEnabled(),

                orders:
                    operationalOrders,

                reviewOrders
            });

        } catch (error) {
            return handleError(error, res, next);
        }
    };

// =====================================
// INICIAR PREPARAÇÃO
// =====================================

module.exports.prepareOnlineOrder =
    async (req, res, next) => {
        try {
            if (
                process.env.PAYMENTS_V2_ENABLED !== "true"
            ) {
                throw orderError(
                    "Operações V2 desativadas",
                    503
                );
            }

            const { store, user } =
                await getAuthorizedStore(req);

            const { orderId } = req.params;

            validateOrderId(orderId);

            const filter = {
                ...buildOrderFilter(store._id),

                _id: orderId,

                paymentStatus: "paid",

                "stockReservation.status": "consumed",

                "delivery.status": {
                    $nin: REVIEW_DELIVERY_STATUSES
                }
            };

            const order = await Order.findOneAndUpdate(
                {
                    ...filter,
                    status: "confirmed"
                },
                {
                    $set: {
                        status: "preparing",
                        employee: user._id
                    },
                    $inc: {
                        paymentRevision: 1
                    }
                },
                {
                    returnDocument: "after",
                    runValidators: true
                }
            );

            if (!order) {
                const existing = await Order.findOne({
                    ...filter,
                    status: "preparing"
                });

                if (existing) {
                    return res.send({
                        orderId: String(existing._id),
                        status: existing.status
                    });
                }

                throw orderError(
                    "Pedido indisponível para preparação"
                );
            }

            return res.send({
                orderId: String(order._id),
                status: order.status
            });

        } catch (error) {
            return handleError(error, res, next);
        }
    };

// =====================================
// SOLICITAR ENTREGADOR
// =====================================

module.exports.requestOnlineDelivery =
    async (req, res, next) => {
        try {
            const { store } =
                await getAuthorizedStore(req);

            const { orderId } = req.params;
            const { packageSize } = req.body || {};

            validateOrderId(orderId);

            if (
                ["small", "medium", "large", "xlarge"]
                    .includes(packageSize) === false
            ) {
                throw orderError(
                    "Selecione um tamanho de embalagem válido",
                    400
                );
            }

            const delivery = await dispatchOrderDelivery({
                orderId,
                storeId: store._id,
                packageSize
            });

            res.set("Cache-Control", "no-store");

            return res.status(
                delivery.providerDeliveryId ? 200 : 202
            ).send({
                orderId,
                delivery: serializeDelivery(delivery)
            });

        } catch (error) {
            return handleError(error, res, next);
        }
    };

// =====================================
// SINCRONIZAR ENTREGA
// =====================================

module.exports.refreshOnlineDelivery =
    async (req, res, next) => {
        try {
            const { store } =
                await getAuthorizedStore(req);

            const { orderId } = req.params;

            validateOrderId(orderId);

            const delivery = await syncOrderDelivery({
                orderId,
                storeId: store._id
            });

            res.set("Cache-Control", "no-store");

            return res.send({
                orderId,
                delivery: serializeDelivery(delivery)
            });

        } catch (error) {
            return handleError(error, res, next);
        }
    };

// =====================================
// RECUPERAR ENTREGA - SOMENTE OWNER
// =====================================

module.exports.recoverOnlineDelivery =
    async (req, res, next) => {
        try {
            const { store, user } =
                await getAuthorizedStore(req);

            if (user.role !== "owner") {
                throw orderError(
                    "Somente o proprietário pode recuperar entregas",
                    403
                );
            }

            const { orderId } = req.params;

            validateOrderId(orderId);

            const { providerDeliveryId } = req.body || {};

            if (
                typeof providerDeliveryId !== "string" ||
                !/^del_[a-zA-Z0-9_-]+$/.test(
                    providerDeliveryId
                ) ||
                providerDeliveryId.length > 200
            ) {
                throw orderError(
                    "Identificador Uber inválido",
                    400
                );
            }

            const delivery = await recoverOrderDelivery({
                orderId,
                storeId: store._id,
                providerDeliveryId
            });

            res.set("Cache-Control", "no-store");

            return res.send({
                orderId,
                delivery: serializeDelivery(delivery)
            });

        } catch (error) {
            return handleError(error, res, next);
        }
    };


// =====================================
// CONSULTAR ENTREGA IFOOD - HOMOLOGACAO
// =====================================

module.exports.getIfoodManagementStatus =
    async (req, res, next) => {

        try {

            const {
                validateDispatchEnvironment
            } = require(
                "../services/ifood/ifoodDispatchEnvironment"
            );

            const {
                readIfoodManagementStatus
            } = require(
                "../services/ifood/ifoodManagementStatus"
            );

            // Bloquear qualquer ambiente
            // diferente da homologacao.

            validateDispatchEnvironment(
                mongoose.connection
            );

            const {
                store
            } = await getAuthorizedStore(req);

            const {
                orderId
            } = req.params;

            validateOrderId(orderId);

            const order = await Order.findOne({

                ...buildOrderFilter(store._id),

                _id: orderId,

                fulfillmentMethod: "delivery"

            }).select("_id store").lean();

            if (!order) {

                return res.status(404).send({

                    code: "IFOOD_ORDER_NOT_FOUND",

                    message: "Pedido de entrega nao encontrado"
                });
            }

            const result =
                await readIfoodManagementStatus({

                    connection:
                        mongoose.connection,

                    storeId:
                        store._id,

                    orderId:
                        order._id
                });

            res.set(
                "Cache-Control",
                "no-store"
            );

            return res.send(result);

        } catch (error) {

            if (

                typeof error.code === "string" &&

                error.code.startsWith("IFOOD_")

            ) {

                const status = [

                    400,
                    403,
                    404,
                    409,
                    503

                ].includes(error.statusCode)

                    ? error.statusCode

                    : 503;

                return res.status(status).send({

                    code: error.code,

                    message:
                        "Consulta iFood indisponivel no ambiente atual"
                });
            }

            return handleError(
                error,
                res,
                next
            );
        }
    };


// =====================================
// LALAMOVE - MANAGEMENT
// =====================================

const lalamoveManagement = require(
    "../services/lalamove/lalamoveManagementPolicy"
);

const {

    quoteLalamoveForDispatch

} = require(
    "../services/lalamove/lalamoveCheckoutPreview"
);

const {

    createLalamoveDispatchService

} = require(
    "../services/lalamove/lalamoveDispatchService"
);

const {

    createLalamoveOrderTransport

} = require(
    "../services/lalamove/lalamoveOrderTransport"
);

async function getLalamoveManagementContext(req) {

    const { orderId } = req.params;

    validateOrderId(orderId);

    if (!lalamoveManagement.managementAllowed({

        connection: mongoose.connection,

        storeId: process.env.MP_TEST_STORE_ID,

        orderId

    })) {

        throw orderError(
            "Operacao Lalamove indisponivel neste ambiente.",
            503
        );
    }

    const { store, user } = await getAuthorizedStore(req);

    const order = await Order.findOne({

        ...buildOrderFilter(store._id),

        _id: orderId,

        client: process.env.MP_TEST_BUYER_CLIENT_ID,

        fulfillmentMethod: "delivery",

        paymentSchemaVersion: 2,

        paymentEnvironment: "test",

        "delivery.provider": "lalamove"

    }).lean();

    if (!order) {

        throw orderError(
            "Pedido Lalamove nao encontrado.",
            404
        );
    }

    const existing = await Delivery.findOne({

        order: order._id

    }).lean();

    if (

        existing &&

        (

            String(existing.store) !== String(store._id) ||

            existing.provider !== "lalamove" ||

            existing.environment !== "test" ||

            existing.providerAccount !==
                process.env.LALAMOVE_PROVIDER_ACCOUNT
        )

    ) {

        throw orderError(
            "Pedido possui outra entrega vinculada.",
            409
        );
    }

    return {

        store,

        order,

        user,

        existing
    };
}

module.exports.getLalamoveManagementDelivery =
    async (req, res, next) => {

        try {

            res.set("Cache-Control", "no-store");

            const context =
                await getLalamoveManagementContext(req);

            return res.send({

                provider: "lalamove",

                environment: "test",

                canCancel:

                    context.user.role === "owner" &&

                    lalamoveCancellationPolicy.canCancelDelivery({

                        order: context.order,

                        delivery: context.existing
                    }),

                canDispatch:
                    lalamoveManagement.canDispatch({

                        connection: mongoose.connection,

                        store: context.store,

                        order: context.order,

                        delivery: context.existing
                    }),

                delivery:
                    lalamoveManagement.serializeLalamoveDelivery(
                        context.existing
                    )
            });

        } catch (error) {

            return handleError(error, res, next);
        }
    };

module.exports.requestLalamoveManagementDelivery =
    async (req, res, next) => {

        try {

            res.set("Cache-Control", "no-store");

            if (

                req.body != null &&

                (

                    typeof req.body !== "object" ||

                    Array.isArray(req.body) ||

                    Object.keys(req.body).length !== 0
                )

            ) {

                throw orderError(
                    "A contratacao nao aceita parametros externos.",
                    400
                );
            }

            const context =
                await getLalamoveManagementContext(req);

            if (context.existing) {

                return res.send({

                    provider: "lalamove",

                    environment: "test",

                    canDispatch: false,

                    alreadyExists: true,

                    delivery:
                        lalamoveManagement.serializeLalamoveDelivery(
                            context.existing
                        )
                });
            }

            if (!lalamoveManagement.canDispatch({

                connection: mongoose.connection,

                store: context.store,

                order: context.order,

                delivery: null

            })) {

                throw orderError(
                    "Pedido indisponivel para contratacao.",
                    409
                );
            }

            const transport =
                createLalamoveOrderTransport({

                    fetchImpl:
                        globalThis.fetch.bind(globalThis)
                });

            const service =
                createLalamoveDispatchService({

                    mongoose,

                    Order,

                    Delivery,

                    Store,

                    transport,

                    getQuote: quoteLalamoveForDispatch
                });

            const result = await service.dispatch({

                orderId: context.order._id,

                storeId: context.store._id
            });

            return res.status(
                result.delivery.status === "registered"
                    ? 200
                    : 202
            ).send({

                provider: "lalamove",

                environment: "test",

                canDispatch: false,

                alreadyExists: result.alreadyExists,

                delivery:
                    lalamoveManagement.serializeLalamoveDelivery(
                        result.delivery
                    )
            });

        } catch (error) {

            if (error.code ===
                "LALAMOVE_RESULT_PERSISTENCE_UNCERTAIN") {

                return res.status(503).send({

                    code: error.code,

                    message:
                        "Contratacao incerta. Nao solicite outro entregador."
                });
            }

            return handleError(error, res, next);
        }
    };


// =====================================
// SINCRONIZAR ENTREGA LALAMOVE
// =====================================

const {

    createLalamoveSyncService

} = require(
    "../services/lalamove/lalamoveSyncService"
);

const {

    createLalamoveCourierTransport

} = require("../services/lalamove/lalamoveCourier");

module.exports.refreshLalamoveManagementDelivery =
    async (req, res, next) => {

        try {

            res.set("Cache-Control", "no-store");

            if (

                req.body != null &&

                (

                    typeof req.body !== "object" ||

                    Array.isArray(req.body) ||

                    Object.keys(req.body).length !== 0
                )

            ) {

                throw orderError(

                    "A sincronizacao nao aceita parametros externos.",

                    400
                );
            }

            const context =
                await getLalamoveManagementContext(req);

            if (

                !context.existing?.providerDeliveryId

            ) {

                throw orderError(

                    "Entrega sem identificador externo confirmado.",

                    409
                );
            }

            const transport =
                createLalamoveCourierTransport({

                    fetchImpl:
                        globalThis.fetch.bind(globalThis)
                });

            const service =
                createLalamoveSyncService({

                    mongoose,

                    Order,

                    Delivery,

                    transport
                });

            const delivery = await service.sync({

                orderId: context.order._id,

                storeId: context.store._id
            });

            return res.send({

                provider: "lalamove",

                environment: "test",

                canDispatch: false,

                delivery:

                    lalamoveManagement
                        .serializeLalamoveDelivery(
                            delivery
                        )
            });

        } catch (error) {

            return handleError(error, res, next);
        }
    };


// =====================================
// CANCELAMENTO LALAMOVE - OWNER
// =====================================

const lalamoveCancellationPolicy = require(
    "../services/lalamove/lalamoveCancellationPolicy"
);

const {

    createLalamoveCancellationService

} = require(
    "../services/lalamove/lalamoveCancellationService"
);

module.exports.cancelLalamoveManagementDelivery =
    async (req, res, next) => {

        try {

            res.set("Cache-Control", "no-store");

            if (

                req.body != null &&

                (

                    typeof req.body !== "object" ||

                    Array.isArray(req.body) ||

                    Object.keys(req.body).length !== 0
                )

            ) {

                throw orderError(

                    "O cancelamento nao aceita parametros externos.",

                    400
                );
            }

            const context =
                await getLalamoveManagementContext(req);

            if (context.user.role !== "owner") {

                throw orderError(

                    "Somente o proprietario pode cancelar a entrega.",

                    403
                );
            }

            const transport =
                createLalamoveOrderTransport({

                    fetchImpl:
                        globalThis.fetch.bind(globalThis)
                });

            const service =
                createLalamoveCancellationService({

                    mongoose,

                    Order,

                    Delivery,

                    transport
                });

            const result = await service.cancel({

                orderId: context.order._id,

                storeId: context.store._id
            });

            const confirmed =

                result.delivery.providerStatus ===
                    "CANCELED";

            return res.status(

                confirmed ? 200 : 202

            ).send({

                provider: "lalamove",

                environment: "test",

                canDispatch: false,

                canCancel: false,

                alreadyRequested:
                    result.alreadyRequested,

                delivery:
                    lalamoveManagement.serializeLalamoveDelivery(
                        result.delivery
                    )
            });

        } catch (error) {

            if (

                error.code ===
                    "LALAMOVE_CANCELLATION_REQUIRES_REVIEW"

            ) {

                return res.status(503).send({

                    code: error.code,

                    message:

                        "Cancelamento nao confirmado. " +

                        "Consulte a situacao. " +

                        "Nao solicite outro entregador."
                });
            }

            return handleError(error, res, next);
        }
    };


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

module.exports.getCustomerOrderHistory =
    async (req, res, next) => {
        try {
            const clientId = req.client?._id;

            if (!clientId) {
                throw orderError(
                    "Cliente não autenticado",
                    401
                );
            }

            const allowedVersions = [
                {
                    paymentSchemaVersion: {
                        $ne: 2
                    }
                }
            ];

            if (
                String(clientId) ===
                    process.env.MP_TEST_BUYER_CLIENT_ID &&
                mongoose.isValidObjectId(
                    process.env.MP_TEST_STORE_ID
                )
            ) {
                allowedVersions.push({
                    paymentSchemaVersion: 2,
                    paymentEnvironment: "test",
                    store: process.env.MP_TEST_STORE_ID
                });
            }

            const orders = await Order.find({
                client: clientId,
                channel: "online",
                $or: allowedVersions
            })
                .select(
                    "_id items status total createdAt " +
                    "paymentStatus paymentSchemaVersion " +
                    "paymentEnvironment paidAt delivery.status"
                )
                .sort({ createdAt: -1 })
                .limit(100)
                .lean();

            res.set("Cache-Control", "no-store");

            return res.send(
                orders.map(order => ({
                    _id: String(order._id),
                    items: serializeItems(order.items),
                    status: order.status,
                    total: order.total,
                    createdAt: order.createdAt,

                    paymentSchemaVersion:
                        order.paymentSchemaVersion || 1,

                    paymentEnvironment:
                        order.paymentEnvironment || null,

                    paymentStatus:
                        order.paymentSchemaVersion === 2
                            ? order.paymentStatus
                            : null,

                    paidAt:
                        order.paidAt || null,

                    deliveryStatus:
                        order.delivery?.status || null
                }))
            );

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

                provider: "uber_direct",

                environment: "test",

                providerAccount:
                    process.env.UBER_TEST_CUSTOMER_ID || ""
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

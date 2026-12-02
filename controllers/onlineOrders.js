
const mongoose = require("mongoose");

const Order = require("../models/orders");
const User = require("../models/users");
const Store = require("../models/stores");

const OPERATIONAL_STATUSES = [
    "confirmed",
    "preparing",
    "out_for_delivery",
    "completed"
];

function orderError(message, statusCode = 409) {

    return Object.assign(
        new Error(message),
        { statusCode }
    );
}

// =====================================
// TRATAMENTO DE ERROS
// =====================================

function handleError(error, res, next) {

    if ([400, 401, 403, 404, 409, 503].includes(
        error.statusCode
    )) {

        return res.status(error.statusCode).send({
            message: error.message
        });
    }

    return next(error);
}

// =====================================
// VALIDAR ACESSO À LOJA DE TESTE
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

            store.owners.some(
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

    return {
        store,
        user
    };
}

// =====================================
// FILTRO BASE DOS PEDIDOS V2
// =====================================

function buildOrderFilter(storeId) {

    return {

        store: storeId,

        channel: "online",

        paymentSchemaVersion: 2,

        paymentEnvironment: "test"

    };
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

            // Preservar pedidos antigos.

            const allowedVersions = [

                {
                    paymentSchemaVersion: {
                        $ne: 2
                    }
                }

            ];

            // Pedidos V2 de teste somente para
            // o cliente autorizado.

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

            const response = orders.map(order => ({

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

            }));

            res.set("Cache-Control", "no-store");

            return res.send(response);

        } catch (error) {

            return handleError(error, res, next);
        }
    };

// =====================================
// SERIALIZAR PEDIDOS DO MANAGEMENT
// =====================================

function serializeManagementOrder(order) {

    const address = order.customer?.address || {};

    return {

        _id: String(order._id),

        status: order.status,

        paymentStatus: order.paymentStatus,

        paymentEnvironment: order.paymentEnvironment,

        stockReservationStatus:
            order.stockReservation?.status || null,

        createdAt: order.createdAt,

        paidAt: order.paidAt || null,

        customer: {

            name: order.customer?.name || "",

            phone: order.customer?.phone || "",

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

        items: serializeItems(order.items),

        subtotal: order.subtotal,

        deliveryFee: order.deliveryFee,

        serviceFee:
            order.serviceFee?.amount || 0,

        total: order.total,

        deliveryStatus:
            order.delivery?.status || null,

        reviewReason:
            order.delivery?.reviewReason || null,

        latestDeliveryFee:

            Number.isSafeInteger(
                order.delivery?.latestQuote?.feeInCents
            )

                ? order.delivery.latestQuote.feeInCents / 100

                : null

    };
}

// =====================================
// LISTAR PEDIDOS ONLINE NO MANAGEMENT
// =====================================

module.exports.getOnlineManagementOrders =
    async (req, res, next) => {

        try {

            const { store } =
                await getAuthorizedStore(req);

            const baseFilter =
                buildOrderFilter(store._id);

            const fields =

                "_id status paymentStatus paymentEnvironment " +

                "stockReservation.status createdAt paidAt " +

                "customer.name customer.phone customer.address " +

                "items subtotal deliveryFee serviceFee.amount " +

                "total delivery.status delivery.reviewReason " +

                "delivery.latestQuote.feeInCents";

            // Pedidos aptos ao atendimento.

            const operationalOrders = await Order.find({

                ...baseFilter,

                status: {
                    $in: OPERATIONAL_STATUSES
                },

                paymentStatus: "paid",

                "stockReservation.status": "consumed",

                "delivery.status": {
                    $ne: "quote_review"
                }

            })
                .select(fields)
                .sort({ createdAt: -1 })
                .limit(100)
                .lean();

            // Pedidos que precisam de intervenção.

            const reviewOrders = await Order.find({

                ...baseFilter,

                $or: [

                    {
                        paymentStatus: {
                            $in: [
                                "needs_review",
                                "partially_paid",
                                "partially_refunded",
                                "refunded"
                            ]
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
                        "delivery.status": "quote_review"
                    }

                ]

            })
                .select(fields)
                .sort({ createdAt: -1 })
                .limit(100)
                .lean();

            res.set("Cache-Control", "no-store");

            return res.send({

                store: {

                    _id: String(store._id),

                    name: store.name

                },

                environment: "test",

                canPrepare:

                    process.env.PAYMENTS_V2_ENABLED === "true",

                orders:

                    operationalOrders.map(
                        serializeManagementOrder
                    ),

                reviewOrders:

                    reviewOrders.map(
                        serializeManagementOrder
                    )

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

            if (!mongoose.isValidObjectId(orderId)) {

                throw orderError(
                    "Identificador do pedido inválido",
                    400
                );
            }

            const filter = {

                ...buildOrderFilter(store._id),

                _id: orderId,

                paymentStatus: "paid",

                "stockReservation.status": "consumed",

                "delivery.status": {
                    $ne: "quote_review"
                }

            };

            const order =
                await Order.findOneAndUpdate(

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

                        new: true,

                        runValidators: true

                    }
                );

            if (!order) {

                // Repetir a solicitação não deverá
                // iniciar uma segunda preparação.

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

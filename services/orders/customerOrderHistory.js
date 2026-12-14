"use strict";

const ACTIVE_COURIER_MAX_AGE = 90000;

const KNOWN_PROVIDERS = [

    "uber_direct",

    "lalamove",

    "ifood"
];

function validId(value) {

    return /^[a-f0-9]{24}$/i.test(
        String(value || "")
    );
}

function safeText(value, limit = 200) {

    if (
        typeof value !== "string" ||
        value.length > limit ||
        /[\u0000-\u001f\u007f-\u009f]/.test(value)
    ) {

        return null;
    }

    return value.trim() || null;
}

function safeMoney(value) {

    return typeof value === "number" &&
        Number.isFinite(value) &&
        value >= 0

        ? value

        : null;
}

function serializeAddress(address) {

    if (!address) return null;

    const result = {};

    for (const key of [

        "street",

        "number",

        "complement",

        "neighborhood",

        "city",

        "state",

        "zipCode",

        "reference"

    ]) {

        result[key] =
            safeText(address[key], 300);
    }

    return Object.values(result).some(Boolean)

        ? result

        : null;
}

// =====================================
// ETAPA VISIVEL AO CONSUMIDOR
// =====================================

function getTrackingStage(order) {

    const status = order.status;

    const payment =

        order.paymentSchemaVersion === 2

            ? order.paymentStatus

            : null;

    const deliveryStatus =
        order.delivery?.status;

    if (status === "cancelled") {

        return "cancelled";
    }

    if (

        payment === "refunded" ||

        payment === "partially_refunded"

    ) {

        return "payment_refunded";
    }

    if (

        payment === "needs_review" ||

        payment === "partially_paid"

    ) {

        return "payment_review";
    }

    if (payment === "unpaid") {

        return status === "pending"

            ? "awaiting_payment"

            : "payment_review";
    }

    if ([

        "quote_review",

        "delivery_review",

        "canceled",

        "returned"

    ].includes(deliveryStatus)) {

        return "delivery_review";
    }

    if (status === "completed") {

        return "completed";
    }

    if (status === "out_for_delivery") {

        return "on_way";
    }

    if (status === "preparing") {

        if (order.fulfillmentMethod === "delivery") {

            if (deliveryStatus === "dispatching") {

                return "requesting_driver";
            }

            if (deliveryStatus === "pending") {

                return "searching_driver";
            }

            if (deliveryStatus === "pickup") {

                return "driver_assigned";
            }
        }

        return "preparing";
    }

    if (status === "confirmed") {

        return "confirmed";
    }

    if (status === "pending") {

        return payment === "paid"

            ? "payment_confirmed"

            : "received";
    }

    return "unknown";
}

// =====================================
// IDENTIDADE DA ENTREGA
// =====================================

function matchesDelivery(order, delivery, env) {

    if (

        !delivery ||

        order.paymentSchemaVersion !== 2 ||

        order.paymentEnvironment !== "test" ||

        order.fulfillmentMethod !== "delivery" ||

        String(order.client) !==
            env.MP_TEST_BUYER_CLIENT_ID ||

        String(order.store) !==
            env.MP_TEST_STORE_ID ||

        String(delivery.order) !==
            String(order._id) ||

        String(delivery.store) !==
            String(order.store) ||

        delivery.environment !== "test" ||

        delivery.provider !==
            order.delivery?.provider ||

        !order.delivery?.deliveryId ||

        delivery.providerDeliveryId !==
            order.delivery.deliveryId ||

        !order.delivery?.quoteId ||

        delivery.quoteId !==
            order.delivery.quoteId

    ) {

        return false;
    }

    const account =

        delivery.provider === "lalamove"

            ? env.LALAMOVE_PROVIDER_ACCOUNT

            : delivery.provider === "uber_direct"

                ? env.UBER_TEST_CUSTOMER_ID

                : null;

    return Boolean(

        account &&

        delivery.providerAccount === account
    );
}

function serializeActiveCourier({

    order,

    delivery,

    env = process.env,

    now = Date.now()

}) {

    if (

        !matchesDelivery(order, delivery, env) ||

        delivery.status !== "registered" ||

        delivery.reviewReason ||

        delivery.lalamoveCancellationRequestedAt ||

        order.paymentStatus !== "paid" ||

        !delivery.courier

    ) {

        return null;
    }

    const stage =
        getTrackingStage(order);

    if (![
        "driver_assigned",
        "on_way"
    ].includes(stage)) {

        return null;
    }

    const compatible =

        delivery.provider === "lalamove"

            ? (

                stage === "driver_assigned" &&

                delivery.providerStatus === "ON_GOING"

            ) || (

                stage === "on_way" &&

                delivery.providerStatus === "PICKED_UP"
            )

            : (

                stage === "driver_assigned" &&

                delivery.providerStatus === "pickup"

            ) || (

                stage === "on_way" &&

                [

                    "pickup_complete",

                    "dropoff"

                ].includes(delivery.providerStatus)
            );

    if (!compatible) return null;

    if (

        !delivery.courier.observedAt ||

        !delivery.lastSyncedAt

    ) {

        return null;
    }

    const observedAt =
        new Date(
            delivery.courier.observedAt
        ).getTime();

    const lastSyncedAt =
        new Date(
            delivery.lastSyncedAt
        ).getTime();

    // Nao apresentar motorista antigo como atual.

    if (

        !Number.isFinite(observedAt) ||

        !Number.isFinite(lastSyncedAt) ||

        observedAt > now ||

        lastSyncedAt > now ||

        now - observedAt >= ACTIVE_COURIER_MAX_AGE ||

        now - lastSyncedAt >= ACTIVE_COURIER_MAX_AGE

    ) {

        return null;
    }

    const name =
        safeText(delivery.courier.name, 120);

    const rawPlate =
        safeText(
            delivery.courier.vehicleLicensePlate,
            24
        );

    const vehicleLicensePlate =

        rawPlate && /^[A-Za-z0-9* -]+$/.test(rawPlate)

            ? rawPlate

            : null;

    if (!name && !vehicleLicensePlate) {

        return null;
    }

    return {

        name,

        vehicleLicensePlate,

        observedAt:
            new Date(observedAt).toISOString()
    };
}

// =====================================
// SERIALIZACAO PUBLICA
// =====================================

function serializeCustomerOrder({

    order,

    delivery,

    env = process.env,

    now = Date.now()

}) {

    const linked =
        matchesDelivery(order, delivery, env);

    const validMethods = [

        "cash",

        "pix",

        "credit",

        "debit",

        "voucher"
    ];

    const paymentMethods = [

        ...new Set(

            (order.payments || [])

                .map(payment => payment.method)

                .filter(method =>
                    validMethods.includes(method)
                )
        )
    ];

    return {

        _id: String(order._id),

        items: (order.items || []).map(item => ({

            _id: item._id
                ? String(item._id)
                : null,

            name: item.name,

            category: item.category,

            quantity: item.quantity,

            unitPrice: safeMoney(item.unitPrice),

            subtotal: safeMoney(item.subtotal)

        })),

        status: order.status,

        total: safeMoney(order.total),

        subtotal: safeMoney(order.subtotal),

        originalSubtotal:
            safeMoney(order.originalSubtotal),

        promotionDiscount:
            safeMoney(order.promotionDiscount),

        deliveryFee:
            safeMoney(order.deliveryFee),

        serviceFee:
            safeMoney(order.serviceFee?.amount),

        createdAt: order.createdAt,

        paymentSchemaVersion:
            order.paymentSchemaVersion || 1,

        paymentEnvironment:
            order.paymentEnvironment || null,

        paymentStatus:

            order.paymentSchemaVersion === 2

                ? order.paymentStatus || null

                : null,

        paymentMethods,

        paidAt: order.paidAt || null,

        fulfillmentMethod:
            order.fulfillmentMethod || null,

        address:

            order.fulfillmentMethod === "pickup"

                ? null

                : serializeAddress(
                    order.customer?.address
                ),

        deliveryStatus:
            order.delivery?.status || null,

        deliveryProvider:

            KNOWN_PROVIDERS.includes(
                order.delivery?.provider
            )

                ? order.delivery.provider

                : null,

        trackingStage:
            getTrackingStage(order),

        lastDeliveryUpdate:

            linked

                ? delivery.lastSyncedAt || null

                : null,

        courier:

            linked

                ? serializeActiveCourier({

                    order,

                    delivery,

                    env,

                    now
                })

                : null
    };
}

// =====================================
// CONSULTA EXCLUSIVA DO CLIENTE
// =====================================

async function readCustomerOrderHistory({

    Order,

    Delivery,

    clientId,

    env = process.env,

    now = Date.now()

}) {

    if (!validId(clientId)) {

        throw Object.assign(

            new Error("Cliente nao autenticado"),

            { statusCode: 401 }
        );
    }

    // Preservar a politica existente:
    // pedidos antigos e pedidos V2 de homologacao
    // somente para o comprador autorizado.

    const allowedVersions = [

        {

            paymentSchemaVersion: {

                $ne: 2
            }
        }
    ];

    if (

        String(clientId) ===
            env.MP_TEST_BUYER_CLIENT_ID &&

        validId(env.MP_TEST_STORE_ID)

    ) {

        allowedVersions.push({

            paymentSchemaVersion: 2,

            paymentEnvironment: "test",

            store: env.MP_TEST_STORE_ID
        });
    }

    const orders = await Order.find({

        client: clientId,

        channel: "online",

        $or: allowedVersions

    })
        .select(

            "_id client store status createdAt paidAt " +

            "items._id items.name items.category " +

            "items.quantity items.unitPrice items.subtotal " +

            "total subtotal originalSubtotal promotionDiscount " +

            "deliveryFee serviceFee.amount fulfillmentMethod " +

            "paymentStatus paymentSchemaVersion paymentEnvironment " +

            "payments.method customer.address " +

            "delivery.provider delivery.status " +

            "delivery.deliveryId delivery.quoteId"
        )
        .sort({

            createdAt: -1,

            _id: -1
        })
        .limit(100)
        .lean();

    const activeOrders = orders.filter(order =>

        order.paymentSchemaVersion === 2 &&

        order.paymentEnvironment === "test" &&

        String(order.client) === String(clientId) &&

        String(order.client) ===
            env.MP_TEST_BUYER_CLIENT_ID &&

        String(order.store) ===
            env.MP_TEST_STORE_ID &&

        order.fulfillmentMethod === "delivery" &&

        Boolean(order.delivery?.deliveryId) &&

        [

            "driver_assigned",

            "on_way",

            "searching_driver",

            "delivery_review"

        ].includes(getTrackingStage(order))
    );

    const accounts = [];

    if (env.LALAMOVE_PROVIDER_ACCOUNT) {

        accounts.push({

            provider: "lalamove",

            providerAccount:
                env.LALAMOVE_PROVIDER_ACCOUNT
        });
    }

    if (env.UBER_TEST_CUSTOMER_ID) {

        accounts.push({

            provider: "uber_direct",

            providerAccount:
                env.UBER_TEST_CUSTOMER_ID
        });
    }

    let deliveries = [];

    if (activeOrders.length && accounts.length) {

        deliveries = await Delivery.find({

            order: {

                $in: activeOrders.map(
                    order => order._id
                )
            },

            store: env.MP_TEST_STORE_ID,

            environment: "test",

            $or: accounts

        })
            .select(

                "order store provider providerAccount " +

                "environment providerDeliveryId quoteId " +

                "status providerStatus reviewReason " +

                "courier.name courier.vehicleLicensePlate " +

                "courier.observedAt lastSyncedAt " +

                "lalamoveCancellationRequestedAt"
            )
            .lean();
    }

    const deliveryByOrder = new Map(

        deliveries.map(delivery => [

            String(delivery.order),

            delivery
        ])
    );

    return orders.map(order =>

        serializeCustomerOrder({

            order,

            delivery: deliveryByOrder.get(
                String(order._id)
            ),

            env,

            now
        })
    );
}

module.exports = {

    getTrackingStage,

    matchesDelivery,

    serializeActiveCourier,

    serializeCustomerOrder,

    readCustomerOrderHistory
};

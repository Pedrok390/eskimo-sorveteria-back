"use strict";

const assert = require("node:assert/strict");

const mongoose = require("mongoose");

const {
    randomUUID
} = require("node:crypto");

// =====================================
// AMBIENTE ISOLADO
// =====================================

const DATABASE =
    "eskimo_approval_test";

const URI =
    "mongodb://127.0.0.1:27017/" + DATABASE;

Object.assign(process.env, {

    NODE_ENV: "development",

    MONGODB_URI: URI,

    APPROVAL_DATABASE: DATABASE,

    LALAMOVE_DELIVERY_ENABLED: "false",

    IFOOD_DELIVERY_TEST_ENABLED: "false",

    UBER_DELIVERY_TEST_ENABLED: "false",

    IFOOD_EVENT_WORKER_ENABLED: "false"
});

mongoose.set(
    "autoIndex",
    false
);

mongoose.set(
    "autoCreate",
    false
);

const Order =
    require("../models/orders");

const Delivery =
    require("../models/deliveries");

const {

    findExistingDelivery,

    reserveSharedDelivery

} = require(
    "../services/delivery/sharedDeliveryClaim"
);

const storeId =
    new mongoose.Types.ObjectId();

const orderIds = [

    new mongoose.Types.ObjectId(),

    new mongoose.Types.ObjectId(),

    new mongoose.Types.ObjectId()
];

const [
    orderId,
    expiredOrderId,
    unpaidOrderId
] = orderIds;

let cleanupAuthorized = false;

let checks = 0;

let externalAttempts = 0;

globalThis.fetch = async () => {

    externalAttempts++;

    throw new Error(
        "REQUISICAO_EXTERNA_BLOQUEADA"
    );
};

function approve(label) {

    checks++;

    console.log(

        "[OK " + checks + "]",

        label
    );
}

function guardDatabase() {

    assert.equal(

        mongoose.connection.db.databaseName,

        DATABASE
    );

    assert.equal(

        mongoose.connection.host,

        "127.0.0.1"
    );
}

// =====================================
// DADOS SINTETICOS
// =====================================

function createOrder(
    id,
    overrides = {}
) {

    return {

        _id: id,

        store: storeId,

        channel: "online",

        fulfillmentMethod: "delivery",

        status: "preparing",

        paymentStatus: "paid",

        paymentSchemaVersion: 2,

        paymentEnvironment: "test",

        paymentRevision: 0,

        stockReservation: {

            status: "consumed"
        },

        delivery: {

            provider: "lalamove",

            status: "quoted",

            deliveryId: null
        },

        ...overrides
    };
}

function buildReservation(
    id,
    overrides = {}
) {

    const expiresAt =
        new Date(Date.now() + 300000);

    return {

        mongoose,

        Order,

        Delivery,

        filter: {

            order: id,

            store: storeId,

            provider: "lalamove",

            providerAccount:
                "sandbox-lalamove-synthetic",

            environment: "test"
        },

        claimFilter: {

            _id: id,

            store: storeId,

            channel: "online",

            status: "preparing",

            paymentStatus: "paid",

            paymentSchemaVersion: 2,

            paymentEnvironment: "test",

            paymentRevision: 0,

            "stockReservation.status":
                "consumed",

            "delivery.provider":
                "lalamove",

            "delivery.status":
                "quoted",

            "delivery.deliveryId":
                null
        },

        quote: {

            quoteId: randomUUID(),

            feeInCents: 838,

            currency: "BRL"
        },

        quoteExpiresAt:
            expiresAt,

        packageSize:
            "small",

        externalReference:
            randomUUID(),

        idempotencyKey:
            randomUUID(),

        ...overrides
    };
}

// =====================================
// EXECUCAO
// =====================================

async function main() {

    try {

        await mongoose.connect(URI, {

            serverSelectionTimeoutMS: 5000,

            autoIndex: false,

            autoCreate: false
        });

        guardDatabase();

        approve(
            "Banco de homologacao confirmado"
        );

        const db =
            mongoose.connection.db;

        const topology =
            await db.command({
                hello: 1
            });

        assert.ok(

            topology.setName,

            "MongoDB sem replica set"
        );

        approve(
            "MongoDB suporta transacoes"
        );

        assert.equal(

            await Order.collection.countDocuments({

                _id: {
                    $in: orderIds
                }
            }),

            0
        );

        assert.equal(

            await Delivery.collection.countDocuments({

                order: {
                    $in: orderIds
                }
            }),

            0
        );

        cleanupAuthorized = true;

        await Order.collection.insertMany([

            createOrder(orderId),

            createOrder(expiredOrderId),

            createOrder(unpaidOrderId, {

                paymentStatus: "pending"
            })
        ]);

        approve(
            "Pedidos sinteticos isolados"
        );

        await Delivery.createIndexes();

        const indexes =
            await Delivery.collection.indexes();

        assert.ok(

            indexes.some(index =>

                index.unique === true &&

                Object.keys(index.key)
                    .length === 1 &&

                index.key.order === 1
            ),

            "Indice unico por pedido ausente"
        );

        approve(
            "Indice unico de entrega confirmado"
        );

        // =====================================
        // RESERVAS SIMULTANEAS
        // =====================================

        const input =
            buildReservation(orderId);

        const outcomes =
            await Promise.allSettled([

                reserveSharedDelivery(input),

                reserveSharedDelivery(input),

                reserveSharedDelivery(input)
            ]);

        const successful = outcomes

            .filter(item =>
                item.status === "fulfilled"
            )

            .map(item =>
                item.value
            );

        const newReservations = successful.filter(

            item => item.alreadyExists === false
        );

        assert.equal(

            newReservations.length,

            1,

            "Mais de uma reserva foi criada"
        );

        const saved =
            await Delivery.findOne({

                order: orderId,

                store: storeId
            }).lean();

        assert.ok(saved);

        assert.equal(

            saved.provider,

            "lalamove"
        );

        assert.equal(

            saved.environment,

            "test"
        );

        assert.equal(

            saved.quotedFeeInCents,

            838
        );

        assert.equal(

            await Delivery.countDocuments({

                order: orderId
            }),

            1
        );

        approve(
            "Tres solicitacoes produziram uma unica reserva"
        );

        const order =
            await Order.findById(
                orderId
            ).lean();

        assert.equal(

            order.delivery.status,

            "dispatching"
        );

        assert.equal(

            order.paymentRevision,

            1
        );

        approve(
            "Pedido atualizado atomicamente"
        );

        // =====================================
        // IDEMPOTENCIA
        // =====================================

        const repeated =
            await reserveSharedDelivery(input);

        assert.equal(

            repeated.alreadyExists,

            true
        );

        assert.equal(

            String(repeated.delivery._id),

            String(saved._id)
        );

        approve(
            "Repeticao recupera reserva existente"
        );

        // =====================================
        // CONFLITO ENTRE PRESTADORES
        // =====================================

        for (const provider of [

            "uber_direct",

            "ifood"
        ]) {

            await assert.rejects(

                findExistingDelivery({

                    Delivery,

                    filter: {

                        ...input.filter,

                        provider,

                        providerAccount:
                            "synthetic-" + provider
                    }
                }),

                {
                    code:
                        "DELIVERY_PROVIDER_CONFLICT"
                }
            );

            approve(

                "Reserva Lalamove bloqueia " +

                provider
            );
        }

        // =====================================
        // CONTA LOGISTICA DIVERGENTE
        // =====================================

        await assert.rejects(

            findExistingDelivery({

                Delivery,

                filter: {

                    ...input.filter,

                    providerAccount:
                        "different-account"
                }
            }),

            {
                code:
                    "DELIVERY_PROVIDER_CONFLICT"
            }
        );

        approve(
            "Outra conta logistica bloqueada"
        );

        // =====================================
        // AMBIENTE COMERCIAL BLOQUEADO
        // =====================================

        await assert.rejects(

            findExistingDelivery({

                Delivery,

                filter: {

                    ...input.filter,

                    environment:
                        "production"
                }
            }),

            {
                code:
                    "DELIVERY_IDENTITY_INVALID"
            }
        );

        approve(
            "Ambiente comercial bloqueado"
        );

        // =====================================
        // COTACAO EXPIRADA
        // =====================================

        await assert.rejects(

            reserveSharedDelivery(

                buildReservation(

                    expiredOrderId,

                    {
                        quoteExpiresAt:
                            new Date(Date.now() - 1000)
                    }
                )
            ),

            {
                code:
                    "DELIVERY_QUOTE_EXPIRED"
            }
        );

        assert.equal(

            await Delivery.countDocuments({

                order: expiredOrderId
            }),

            0
        );

        approve(
            "Cotacao expirada nao cria reserva"
        );

        // =====================================
        // PEDIDO SEM PAGAMENTO
        // =====================================

        await assert.rejects(

            reserveSharedDelivery(

                buildReservation(
                    unpaidOrderId
                )
            ),

            {
                code:
                    "DELIVERY_CLAIM_CONFLICT"
            }
        );

        assert.equal(

            await Delivery.countDocuments({

                order: unpaidOrderId
            }),

            0
        );

        approve(
            "Pedido nao pago bloqueado"
        );

        // =====================================
        // VALIDAR AUSENCIA DE ENVIO EXTERNO
        // =====================================

        assert.equal(

            externalAttempts,

            0
        );

        approve(
            "Nenhum prestador externo acionado"
        );

        console.log(

            "\n[RESULTADO]",

            checks,

            "validacoes integradas aprovadas"
        );

    } finally {

        try {

            if (cleanupAuthorized) {

                guardDatabase();

                const deliveries =

                    await Delivery.collection.deleteMany({

                        order: {

                            $in: orderIds
                        },

                        store: storeId
                    });

                const orders =

                    await Order.collection.deleteMany({

                        _id: {

                            $in: orderIds
                        },

                        store: storeId
                    });

                assert.equal(

                    await Delivery.collection.countDocuments({

                        order: {

                            $in: orderIds
                        }
                    }),

                    0
                );

                assert.equal(

                    await Order.collection.countDocuments({

                        _id: {

                            $in: orderIds
                        }
                    }),

                    0
                );

                console.log(

                    "[ROLLBACK] Entregas removidas:",

                    deliveries.deletedCount
                );

                console.log(

                    "[ROLLBACK] Pedidos removidos:",

                    orders.deletedCount
                );

                console.log(
                    "[OK] Registros sinteticos removidos"
                );
            }

        } finally {

            await mongoose.disconnect();
        }
    }
}

main().catch(error => {

    console.error(

        "[ERRO]",

        error.code || error.name,

        error.message
    );

    process.exitCode = 1;
});

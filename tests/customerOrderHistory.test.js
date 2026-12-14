"use strict";

const test = require("node:test");

const assert = require("node:assert/strict");

const {

    getTrackingStage,

    matchesDelivery,

    serializeActiveCourier,

    serializeCustomerOrder,

    readCustomerOrderHistory

} = require(
    "../services/orders/customerOrderHistory"
);

const NOW = 1800000000000;

function fixture() {

    const env = {

        MP_TEST_BUYER_CLIENT_ID:
            "111111111111111111111111",

        MP_TEST_STORE_ID:
            "222222222222222222222222",

        LALAMOVE_PROVIDER_ACCOUNT:
            "synthetic-lalamove"
    };

    const order = {

        _id: "333333333333333333333333",

        client: env.MP_TEST_BUYER_CLIENT_ID,

        store: env.MP_TEST_STORE_ID,

        channel: "online",

        paymentSchemaVersion: 2,

        paymentEnvironment: "test",

        paymentStatus: "paid",

        fulfillmentMethod: "delivery",

        status: "preparing",

        total: 28.38,

        subtotal: 20,

        deliveryFee: 8.38,

        serviceFee: { amount: 0 },

        customer: {

            cpf: "PRIVATE_CPF",

            phone: "PRIVATE_PHONE",

            address: {

                street: "Rua Teste",

                number: "100"
            }
        },

        items: [

            {

                name: "Sorvete",

                quantity: 2,

                unitPrice: 10,

                subtotal: 20,

                unitCostInCents: 200
            }
        ],

        payments: [

            {

                method: "pix",

                transactionId: "PRIVATE_TRANSACTION"
            }
        ],

        delivery: {

            provider: "lalamove",

            status: "pickup",

            quoteId: "private-quote",

            deliveryId: "private-delivery"
        }
    };

    const delivery = {

        order: order._id,

        store: order.store,

        provider: "lalamove",

        providerAccount:
            env.LALAMOVE_PROVIDER_ACCOUNT,

        environment: "test",

        providerDeliveryId:
            order.delivery.deliveryId,

        quoteId: order.delivery.quoteId,

        status: "registered",

        providerStatus: "ON_GOING",

        reviewReason: null,

        lastSyncedAt: new Date(NOW),

        courier: {

            name: "Motorista teste",

            vehicleLicensePlate: "**ABC1*",

            observedAt: new Date(NOW),

            phone: "PRIVATE_DRIVER_PHONE",

            driverId: "PRIVATE_DRIVER_ID"
        }
    };

    return {

        order,

        delivery,

        env,

        now: NOW
    };
}

for (const [

    status,

    deliveryStatus,

    expected

] of [

    ["confirmed", "quoted", "confirmed"],

    ["preparing", "quoted", "preparing"],

    ["preparing", "dispatching", "requesting_driver"],

    ["preparing", "pending", "searching_driver"],

    ["preparing", "pickup", "driver_assigned"],

    ["out_for_delivery", "pickup_complete", "on_way"],

    ["completed", "delivered", "completed"],

    ["cancelled", "quoted", "cancelled"],

    ["preparing", "delivery_review", "delivery_review"]

]) {

    test(

        "Etapa do pedido: " + expected,

        () => {

            const f = fixture();

            f.order.status = status;

            f.order.delivery.status =
                deliveryStatus;

            assert.equal(

                getTrackingStage(f.order),

                expected
            );
        }
    );
}

test("Pagamento pendente nao indica preparo", () => {

    const f = fixture();

    f.order.status = "pending";

    f.order.paymentStatus = "unpaid";

    assert.equal(

        getTrackingStage(f.order),

        "awaiting_payment"
    );
});

test("Pagamento em analise tem prioridade", () => {

    const f = fixture();

    f.order.paymentStatus = "needs_review";

    assert.equal(

        getTrackingStage(f.order),

        "payment_review"
    );
});

test("Pedido de retirada nao possui motorista", () => {

    const f = fixture();

    f.order.fulfillmentMethod = "pickup";

    assert.equal(

        getTrackingStage(f.order),

        "preparing"
    );

    assert.equal(

        serializeActiveCourier(f),

        null
    );

    assert.equal(

        serializeCustomerOrder(f).address,

        null
    );
});

test("Pedido antigo nao inventa pagamento aprovado", () => {

    const f = fixture();

    f.order.paymentSchemaVersion = 1;

    f.order.paymentStatus = undefined;

    f.order.status = "completed";

    const result =
        serializeCustomerOrder(f);

    assert.equal(

        result.paymentStatus,

        null
    );

    assert.equal(

        result.trackingStage,

        "completed"
    );

    assert.equal(result.courier, null);
});

test("Entregador ativo apresenta nome e placa", () => {

    const result =
        serializeActiveCourier(fixture());

    assert.equal(

        result.name,

        "Motorista teste"
    );

    assert.equal(

        result.vehicleLicensePlate,

        "**ABC1*"
    );
});

for (const [field, value] of [

    ["order", "different-order"],

    ["store", "different-store"],

    ["providerAccount", "different-account"],

    ["environment", "production"],

    ["provider", "uber_direct"],

    ["providerDeliveryId", "different-delivery"],

    ["quoteId", "different-quote"]

]) {

    test(

        "Entrega divergente bloqueada: " + field,

        () => {

            const f = fixture();

            f.delivery[field] = value;

            assert.equal(

                matchesDelivery(

                    f.order,

                    f.delivery,

                    f.env
                ),

                false
            );

            assert.equal(

                serializeActiveCourier(f),

                null
            );
        }
    );
}

test("Motorista desatualizado nao e exposto", () => {

    const f = fixture();

    f.delivery.courier.observedAt =
        new Date(NOW - 90001);

    assert.equal(

        serializeActiveCourier(f),

        null
    );
});

test("Motorista de entrega concluida nao e exposto", () => {

    const f = fixture();

    f.order.status = "completed";

    f.delivery.providerStatus = "COMPLETED";

    assert.equal(

        serializeActiveCourier(f),

        null
    );
});

test("Motorista anterior removido ao reiniciar busca", () => {

    const f = fixture();

    f.order.delivery.status = "pending";

    f.delivery.providerStatus =
        "ASSIGNING_DRIVER";

    assert.equal(

        serializeActiveCourier(f),

        null
    );
});

test("Cancelamento pendente oculta motorista", () => {

    const f = fixture();

    f.delivery.lalamoveCancellationRequestedAt =
        new Date(NOW);

    assert.equal(

        serializeActiveCourier(f),

        null
    );
});

test("Dados particulares e valores internos nao sao enviados", () => {

    const result =
        serializeCustomerOrder(fixture());

    const serialized =
        JSON.stringify(result);

    for (const value of [

        "PRIVATE_CPF",

        "PRIVATE_PHONE",

        "PRIVATE_TRANSACTION",

        "PRIVATE_DRIVER_PHONE",

        "PRIVATE_DRIVER_ID",

        "private-quote",

        "private-delivery",

        "synthetic-lalamove",

        "unitCostInCents",

        "providerAccount"

    ]) {

        assert.equal(

            serialized.includes(value),

            false
        );
    }

    assert.equal(result.total, 28.38);

    assert.equal(result.subtotal, 20);

    assert.equal(result.deliveryFee, 8.38);

    assert.deepEqual(result.paymentMethods, ["pix"]);

    assert.equal(result.address.street, "Rua Teste");
});

function mockQuery(records) {

    const query = {

        select() {

            return query;
        },

        sort() {

            return query;
        },

        limit(value) {

            assert.equal(value, 100);

            return query;
        },

        async lean() {

            return records;
        }
    };

    return query;
}

test("Consulta restringe historico ao cliente autorizado", async () => {

    const f = fixture();

    const result =
        await readCustomerOrderHistory({

            ...f,

            clientId: f.order.client,

            Order: {

                find(filter) {

                    assert.equal(

                        filter.client,

                        f.order.client
                    );

                    assert.equal(

                        filter.channel,

                        "online"
                    );

                    assert.equal(

                        filter.$or[1].store,

                        f.order.store
                    );

                    assert.equal(

                        filter.$or[1].paymentEnvironment,

                        "test"
                    );

                    return mockQuery([f.order]);
                }
            },

            Delivery: {

                find(filter) {

                    assert.deepEqual(

                        filter.order.$in,

                        [f.order._id]
                    );

                    assert.equal(

                        filter.store,

                        f.order.store
                    );

                    assert.equal(

                        filter.environment,

                        "test"
                    );

                    assert.equal(

                        filter.$or[0].providerAccount,

                        f.env.LALAMOVE_PROVIDER_ACCOUNT
                    );

                    return mockQuery([f.delivery]);
                }
            }
        });

    assert.equal(result.length, 1);

    assert.equal(

        result[0].courier.name,

        "Motorista teste"
    );
});

test("Outro comprador nao recebe pedidos V2 de teste", async () => {

    const f = fixture();

    const result =
        await readCustomerOrderHistory({

            ...f,

            clientId: "444444444444444444444444",

            Order: {

                find(filter) {

                    assert.deepEqual(

                        filter.$or,

                        [

                            {

                                paymentSchemaVersion: {

                                    $ne: 2
                                }
                            }
                        ]
                    );

                    return mockQuery([]);
                }
            },

            Delivery: {

                find() {

                    assert.fail(
                        "Consulta de entrega indevida"
                    );
                }
            }
        });

    assert.deepEqual(result, []);
});

test("Cliente nao autenticado nao consulta banco", async () => {

    const f = fixture();

    await assert.rejects(

        readCustomerOrderHistory({

            ...f,

            clientId: null,

            Order: {

                find() {

                    assert.fail(
                        "Consulta sem autenticacao"
                    );
                }
            }
        }),

        {

            statusCode: 401
        }
    );
});

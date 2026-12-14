"use strict";

const assert = require("node:assert/strict");

const mongoose = require("mongoose");

const {
    randomUUID
} = require("node:crypto");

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

const {

    createLalamoveSyncService

} = require(
    "../services/lalamove/lalamoveSyncService"
);

const {

    createLalamoveCancellationService

} = require(
    "../services/lalamove/lalamoveCancellationService"
);

const {

    createLalamoveMonitor

} = require(
    "../services/lalamove/lalamoveMonitor"
);

const {

    exerciseWebhookHttp

} = require(
    "./testLalamoveWebhookHttpApproval"
);

const DATABASE =
    "eskimo_approval_test";

const URI =
    "mongodb://127.0.0.1:27017/" + DATABASE;

Object.assign(process.env, {

    NODE_ENV: "development",

    APPROVAL_DATABASE: DATABASE,

    MONGODB_URI: URI,

    UBER_DELIVERY_TEST_ENABLED: "false",

    IFOOD_DELIVERY_TEST_ENABLED: "false",

    IFOOD_EVENT_WORKER_ENABLED: "false",

    LALAMOVE_DELIVERY_ENABLED: "false"
});

mongoose.set("autoIndex", false);

mongoose.set("autoCreate", false);

const Order = require("../models/orders");

const Delivery = require("../models/deliveries");

const Store = require("../models/stores");

const storeId =
    new mongoose.Types.ObjectId();

const customerId =
    new mongoose.Types.ObjectId();

const ids = Array.from(

    { length: 5 },

    () => new mongoose.Types.ObjectId()
);

let checks = 0;

let cleanup = false;

let externalRequests = 0;

// Bloquear qualquer acesso HTTP real.

globalThis.fetch = async () => {

    externalRequests++;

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

function buildOrder(id, extra = {}) {

    return {

        _id: id,

        store: storeId,

        client: customerId,

        channel: "online",
        fulfillmentMethod: "delivery",

        status: "preparing",

        paymentSchemaVersion: 2,

        paymentEnvironment: "test",

        paymentStatus: "paid",

        paymentRevision: 0,

        stockReservation: {

            status: "consumed"
        },

        customer: {

            name: "Synthetic recipient",

            phone: "21900000000"
        },

        deliveryFee: 8.38,

        total: 28.38,

        delivery: {

            provider: "lalamove",

            status: "quoted",

            deliveryId: null
        },

        ...extra
    };
}

function createFixture(

    orderId,

    mode = "success"

) {

    let requests = 0;

    let quotes = 0;

    const env = {

        NODE_ENV: "development",

        APPROVAL_DATABASE: DATABASE,

        MONGODB_URI: URI,

        PAYMENTS_V2_ENABLED: "true",

        MP_TEST_STORE_ID:
            String(storeId),

        MP_TEST_BUYER_CLIENT_ID:
            String(customerId),

        LALAMOVE_APPROVAL_ORDER_ID:
            String(orderId),

        LALAMOVE_PROVIDER_ACCOUNT:
            "synthetic-lalamove",

        LALAMOVE_TEST_SENDER_PHONE:
            "21900000000",

        LALAMOVE_ENV: "sandbox",

        LALAMOVE_DELIVERY_ENABLED: "false",

        LALAMOVE_CHECKOUT_PREVIEW_ENABLED: "false",

        LALAMOVE_SANDBOX_DISPATCH_ENABLED: "true",

        LALAMOVE_API_KEY:
            "pk_test_synthetic",

        LALAMOVE_API_SECRET:
            "sk_test_synthetic"
    };

    const quote = {

        provider: "lalamove",

        environment: "test",

        quoteId: randomUUID(),

        currency: "BRL",

        feeInCents: 838,

        serviceType: "LALAGO",

        thermalBag: true,

        dispatchAllowed: false,

        stopIds: ["1001", "1002"],

        expiresAt:

            new Date(
                (Math.floor(Date.now() / 1000) * 1000) + 300123
            ).toISOString()
    };

    if (mode === "different_fee") {

        quote.feeInCents = 1000;
    }

    if (mode === "preview") {

        quote.previewOnly = true;
    }

    const providerOrderId =
        randomUUID();

    const transport =
        createLalamoveOrderTransport({

            env,

            async fetchImpl(url, options) {

                requests++;

                assert.equal(

                    url,

                    "https://rest.sandbox.lalamove.com/v3/orders"
                );

                assert.equal(

                    options.method,

                    "POST"
                );

                // Confirmar que a reserva existe
                // antes do envio simulado.

                const persisted =
                    await Delivery.findOne({

                        order: orderId,

                        store: storeId,

                        provider: "lalamove"
                    }).lean();

                assert.ok(persisted);

                assert.equal(

                    persisted.status,

                    "dispatching"
                );

                const payload =
                    JSON.parse(options.body);

                assert.equal(

                    payload.data.quotationId,

                    quote.quoteId
                );

                if (mode === "timeout") {

                    throw new Error(
                        "Synthetic timeout"
                    );
                }

                return {

                    status: 201,

                    async json() {

                        return {

                            data: {

                                orderId:
                                    providerOrderId,

                                quotationId:
                                    quote.quoteId,

                                status:
                                    "ASSIGNING_DRIVER",

                                priceBreakdown: {

                                    currency: "BRL",

                                    total: "8.38"
                                }
                            }
                        };
                    }
                };
            }
        });

    const service =
        createLalamoveDispatchService({

            mongoose,

            Order,

            Delivery,

            Store,

            env,

            transport,

            async getQuote() {

                quotes++;

                return quote;
            }
        });

    return {

        env,

        providerOrderId,

        requests: () => requests,

        quotes: () => quotes,

        dispatch() {

            return service.dispatch({

                orderId,

                storeId
            });
        }
    };
}

// =====================================
// EXECUCAO
// =====================================

async function main() {

    try {

        await mongoose.connect(URI, {

            autoIndex: false,

            autoCreate: false,

            serverSelectionTimeoutMS: 5000
        });

        guardDatabase();

        approve(
            "Banco de homologacao confirmado"
        );

        const topology =
            await mongoose.connection.db.command({

                hello: 1
            });

        assert.ok(topology.setName);

        approve(
            "MongoDB suporta transacoes"
        );

        assert.equal(

            await Store.collection.countDocuments({

                _id: storeId
            }),

            0
        );

        assert.equal(

            await Order.collection.countDocuments({

                _id: { $in: ids }
            }),

            0
        );

        assert.equal(

            await Delivery.collection.countDocuments({

                order: { $in: ids }
            }),

            0
        );

        cleanup = true;

        await Store.collection.insertOne({

            _id: storeId,

            name: "Synthetic Lalamove store",

            code:

                "LALA-" +

                String(storeId),

            active: true,

            deliverySettings: {

                provider: "lalamove",

                enabled: false,

                revision: 1
            }
        });

        await Order.collection.insertMany([

            buildOrder(ids[0]),

            buildOrder(ids[1]),

            buildOrder(ids[2], {

                paymentStatus: "unpaid"
            }),

            buildOrder(ids[3]),

            buildOrder(ids[4])
        ]);

        approve(
            "Pedidos sinteticos isolados"
        );

        // =====================================
        // CONCORRENCIA REAL
        // =====================================

        const success =
            createFixture(ids[0]);

        const outcomes =
            await Promise.allSettled([

                success.dispatch(),

                success.dispatch(),

                success.dispatch()
            ]);

        console.table(

            outcomes.map((item, index) => ({

                Solicitacao: index + 1,

                Resultado: item.status,

                Codigo:

                    item.status === "rejected"

                        ? item.reason?.code ||
                            item.reason?.name ||
                            "UNKNOWN"

                        : null,

                Mensagem:

                    item.status === "rejected"

                        ? item.reason?.message

                        : null
            }))
        );

        for (const item of outcomes) {

            if (item.status === "rejected") {

                console.error(

                    "[DIAGNOSTICO]",

                    item.reason?.stack
                );

                if (item.reason?.cause) {

                    console.error(

                        "[CAUSA]",

                        item.reason.cause.stack ||
                            item.reason.cause.message
                    );
                }
            }
        }

        assert.ok(

            outcomes.some(item =>
                item.status === "fulfilled"
            ),

            "Nenhuma solicitacao simultanea foi concluida"
        );

        assert.equal(

            success.requests(),

            1
        );

        assert.equal(

            await Delivery.countDocuments({

                order: ids[0]
            }),

            1
        );

        approve(
            "Tres solicitacoes executaram um unico POST simulado"
        );

        const registered =
            await Delivery.findOne({

                order: ids[0]
            }).lean();

        assert.equal(

            registered.status,

            "registered"
        );

        assert.equal(

            registered.providerDeliveryId,

            success.providerOrderId
        );

        assert.equal(

            registered.providerFeeInCents,

            838
        );

        approve(
            "Identificador e frete externo persistidos"
        );

        const savedOrder =
            await Order.findById(ids[0]).lean();

        assert.equal(

            savedOrder.delivery.status,

            "pending"
        );

        assert.equal(

            savedOrder.delivery.deliveryId,

            success.providerOrderId
        );

        assert.equal(

            savedOrder.paymentRevision,

            2
        );

        approve(
            "Pedido e entrega atualizados atomicamente"
        );

        assert.equal(

            savedOrder.deliveryFee,

            8.38
        );

        assert.equal(

            savedOrder.total,

            28.38
        );

        assert.equal(

            savedOrder.paymentStatus,

            "paid"
        );

        approve(
            "Valores financeiros preservados"
        );

        const repeated =
            await success.dispatch();

        assert.equal(

            repeated.alreadyExists,

            true
        );

        assert.equal(

            success.requests(),

            1
        );

        approve(
            "Repeticao nao contrata novamente"
        );

        // =====================================
        // SINCRONIZACAO DA ENTREGA
        // =====================================

        let nextStatus =
            "ON_GOING";

        let syncCalls = 0;

        const syncService =
            createLalamoveSyncService({

                mongoose,

                Order,

                Delivery,

                env: success.env,

                transport: {

                    async getOrder(identity) {

                        syncCalls++;

                        assert.equal(

                            identity.providerOrderId,

                            success.providerOrderId
                        );

                        assert.equal(

                            identity.quoteId,

                            registered.quoteId
                        );

                        return {

                            provider: "lalamove",

                            environment: "test",

                            providerOrderId:
                                success.providerOrderId,

                            quoteId:
                                registered.quoteId,

                            providerStatus:
                                nextStatus,

                            currency: "BRL",

                            feeInCents: 838,

                            courier:

                                ["ON_GOING", "PICKED_UP"]
                                    .includes(nextStatus)

                                    ? {

                                        name:
                                            "Synthetic courier",

                                        vehicleLicensePlate:
                                            "**ABC1*",

                                        observedAt:
                                            new Date()
                                    }

                                    : null,

                            reviewRequired: false
                        };
                    }
                }
            });

        async function sync() {

            return syncService.sync({

                orderId: ids[0],

                storeId
            });
        }

        const monitor =
            createLalamoveMonitor({

                mongoose,

                Delivery,

                syncService,

                env: {

                    ...success.env,

                    LALAMOVE_MONITOR_ENABLED: "true"
                }
            });

        const monitored =
            await exerciseWebhookHttp({

                mongoose,

                Delivery,

                monitor,

                delivery: registered,

                env: success.env,

                approve
            });

        assert.equal(

            monitored.state,

            "synchronized"
        );

        assert.equal(

            monitored.providerStatus,

            "ON_GOING"
        );

        approve(
            "Monitor sincroniza entrega no MongoDB"
        );

        let synced =
            await Delivery.findOne({

                order: ids[0],

                store: storeId
            }).lean();

        assert.equal(

            synced.providerStatus,

            "ON_GOING"
        );

        assert.equal(

            (await Order.findById(ids[0]))
                .delivery.status,

            "pickup"
        );

        approve(
            "Entregador encontrado persistido"
        );

        const identified =
            await Delivery.findOne({

                order: ids[0]
            }).lean();

        assert.equal(

            identified.courier.name,

            "Synthetic courier"
        );

        assert.equal(

            identified.courier.vehicleLicensePlate,

            "**ABC1*"
        );

        approve(
            "Nome e placa do motorista persistidos"
        );

        const {

            readCustomerOrderHistory

        } = require(
            "../services/orders/customerOrderHistory"
        );

        const customerOrders =
            await readCustomerOrderHistory({

                Order,

                Delivery,

                clientId: customerId,

                env: success.env
            });

        const customerOrder =
            customerOrders.find(

                item => item._id === String(ids[0])
            );

        assert.ok(customerOrder);

        assert.equal(

            customerOrder.courier.name,

            "Synthetic courier"
        );

        assert.equal(

            customerOrder.courier.vehicleLicensePlate,

            "**ABC1*"
        );

        assert.equal(

            customerOrder.total,

            28.38
        );

        assert.equal(

            customerOrder.trackingStage,

            "driver_assigned"
        );

        approve(
            "Historico real do cliente apresenta motorista e placa"
        );

        const foreignCustomerOrders =
            await readCustomerOrderHistory({

                Order,

                Delivery,

                clientId: new mongoose.Types.ObjectId(),

                env: success.env
            });

        assert.deepEqual(

            foreignCustomerOrders,

            []
        );

        approve(
            "Historico nao permite acesso por outro comprador"
        );

        nextStatus =
            "ASSIGNING_DRIVER";

        synced = await sync();

        assert.equal(

            synced.providerStatus,

            "ASSIGNING_DRIVER"
        );

        assert.equal(

            (await Order.findById(ids[0]))
                .delivery.status,

            "pending"
        );

        approve(
            "Desistencia antes da coleta retorna a busca"
        );

        const withoutCourier =
            await Delivery.findOne({

                order: ids[0]
            }).lean();

        assert.equal(

            withoutCourier.courier,

            null
        );

        approve(
            "Desistencia remove motorista do MongoDB"
        );

        const afterDriverChange =
            await readCustomerOrderHistory({

                Order,

                Delivery,

                clientId: customerId,

                env: success.env
            });

        const searching =
            afterDriverChange.find(

                item => item._id === String(ids[0])
            );

        assert.equal(

            searching.trackingStage,

            "searching_driver"
        );

        assert.equal(

            searching.courier,

            null
        );

        approve(
            "Historico do cliente remove motorista anterior"
        );

        nextStatus =
            "PICKED_UP";

        await sync();

        assert.equal(

            (await Order.findById(ids[0])).status,

            "out_for_delivery"
        );

        approve(
            "Coleta atualiza pedido atomicamente"
        );

        const duringDelivery =
            await Delivery.findOne({

                order: ids[0]
            }).lean();

        assert.ok(duringDelivery.courier);

        approve(
            "Identificacao permanece durante entrega"
        );

        nextStatus =
            "COMPLETED";

        await sync();

        const completed =
            await Order.findById(ids[0]).lean();

        assert.equal(

            completed.status,

            "completed"
        );

        assert.equal(

            completed.delivery.status,

            "delivered"
        );

        assert.equal(

            completed.deliveryFee,

            8.38
        );

        assert.equal(

            completed.total,

            28.38
        );

        assert.equal(

            completed.paymentStatus,

            "paid"
        );

        approve(
            "Conclusao preserva valores financeiros"
        );

        const terminalDelivery =
            await Delivery.findOne({

                order: ids[0]
            }).lean();

        assert.equal(

            terminalDelivery.courier,

            null
        );

        approve(
            "Entrega concluida remove identificacao ativa"
        );

        nextStatus =
            "ASSIGNING_DRIVER";

        synced = await sync();

        assert.equal(

            synced.providerStatus,

            "COMPLETED"
        );

        assert.equal(

            synced.status,

            "needs_review"
        );

        assert.equal(

            (await Order.findById(ids[0])).status,

            "completed"
        );

        approve(
            "Entrega concluida nao pode ser reaberta"
        );

        assert.equal(

            syncCalls,

            5
        );

        assert.equal(

            success.requests(),

            1
        );

        approve(
            "Sincronizacao nao gera nova contratacao"
        );

        // =====================================
        const terminalCheck =
            await monitor.tick();

        assert.equal(

            terminalCheck.state,

            "terminal"
        );

        assert.equal(

            syncCalls,

            5
        );

        approve(
            "Monitor nao consulta novamente entrega terminal"
        );

        // =====================================
        // FALHA DE COMUNICACAO
        // =====================================

        const uncertain =
            createFixture(

                ids[1],

                "timeout"
            );

        const failed =
            await uncertain.dispatch();

        assert.equal(

            failed.delivery.status,

            "needs_review"
        );

        assert.equal(

            failed.delivery.providerDeliveryId,

            null
        );

        approve(
            "Timeout preserva reserva para revisao"
        );

        const uncertainOrder =
            await Order.findById(ids[1]).lean();

        assert.equal(

            uncertainOrder.delivery.status,

            "delivery_review"
        );

        approve(
            "Pedido sinalizado para revisao"
        );

        await uncertain.dispatch();

        assert.equal(

            uncertain.requests(),

            1
        );

        approve(
            "Contratacao incerta nao recebe novo POST"
        );

        // =====================================
        // PAGAMENTO NAO CONFIRMADO
        // =====================================

        const unpaid =
            createFixture(ids[2]);

        await assert.rejects(

            unpaid.dispatch(),

            {

                code:
                    "LALAMOVE_ORDER_NOT_READY"
            }
        );

        assert.equal(unpaid.requests(), 0);

        assert.equal(unpaid.quotes(), 0);

        approve(
            "Pedido nao pago bloqueado antes da cotacao"
        );

        // =====================================
        // FRETE DIVERGENTE
        // =====================================

        const different =
            createFixture(

                ids[3],

                "different_fee"
            );

        await assert.rejects(

            different.dispatch(),

            {

                code:
                    "LALAMOVE_FEE_REQUIRES_REVIEW"
            }
        );

        assert.equal(

            different.requests(),

            0
        );

        assert.equal(

            await Delivery.countDocuments({

                order: ids[3]
            }),

            0
        );

        approve(
            "Frete divergente bloqueado sem nova cobranca"
        );

        // =====================================
        // PREVIEW NAO PODE CONTRATAR
        // =====================================

        const preview =
            createFixture(

                ids[4],

                "preview"
            );

        await assert.rejects(

            preview.dispatch(),

            {

                code:
                    "LALAMOVE_PREVIEW_QUOTE_BLOCKED"
            }
        );

        assert.equal(

            preview.requests(),

            0
        );

        approve(
            "Cotacao visual nao pode contratar entrega"
        );

        // =====================================
        // CANCELAMENTO SEGURO
        // =====================================

        const cancelFixture =
            createFixture(ids[3]);

        const cancelRegistration =
            await cancelFixture.dispatch();

        assert.equal(

            cancelRegistration.delivery.status,

            "registered"
        );

        let cancelStatus =
            "ASSIGNING_DRIVER";

        let deleteCalls = 0;

        const cancelMethods = [];

        const cancellationTransport =
            createLalamoveOrderTransport({

                env: cancelFixture.env,

                async fetchImpl(url, options) {

                    cancelMethods.push(options.method);

                    assert.equal(

                        url,

                        "https://rest.sandbox.lalamove.com/v3/orders/" +

                            cancelFixture.providerOrderId
                    );

                    if (options.method === "DELETE") {

                        deleteCalls++;

                        const persisted =
                            await Delivery.findOne({

                                order: ids[3]
                            }).lean();

                        assert.ok(

                            persisted
                                .lalamoveCancellationRequestedAt
                        );

                        assert.equal(

                            persisted.status,

                            "needs_review"
                        );

                        const pendingOrder =
                            await Order.findById(ids[3]).lean();

                        assert.equal(

                            pendingOrder.delivery.status,

                            "delivery_review"
                        );

                        cancelStatus = "CANCELED";

                        return { status: 204 };
                    }

                    assert.equal(options.method, "GET");

                    return {

                        status: 200,

                        async json() {

                            return {

                                data: {

                                    orderId:
                                        cancelFixture.providerOrderId,

                                    quotationId:
                                        cancelRegistration.delivery.quoteId,

                                    status:
                                        cancelStatus,

                                    priceBreakdown: {

                                        total: "8.38",

                                        currency: "BRL"
                                    }
                                }
                            };
                        }
                    };
                }
            });

        const cancelService =
            createLalamoveCancellationService({

                mongoose,

                Order,

                Delivery,

                env: cancelFixture.env,

                transport: cancellationTransport
            });

        const cancelInput = {

            orderId: ids[3],

            storeId
        };

        const cancelOutcomes =
            await Promise.allSettled([

                cancelService.cancel(cancelInput),

                cancelService.cancel(cancelInput),

                cancelService.cancel(cancelInput)
            ]);

        assert.ok(

            cancelOutcomes.some(item =>

                item.status === "fulfilled"
            )
        );

        assert.equal(deleteCalls, 1);

        assert.deepEqual(

            cancelMethods,

            ["GET", "DELETE", "GET", "GET"]
        );

        approve(
            "Cancelamentos simultaneos executam um unico DELETE"
        );

        const cancelled =
            await Delivery.findOne({

                order: ids[3]
            }).lean();

        assert.equal(

            cancelled.providerStatus,

            "CANCELED"
        );

        assert.ok(

            cancelled.lalamoveCancellationRequestedAt
        );

        assert.equal(

            cancelled.reviewReason,

            "lalamove_cancellation_confirmed"
        );

        approve(
            "Cancelamento confirmado e persistido"
        );

        const cancelledOrder =
            await Order.findById(ids[3]).lean();

        assert.equal(

            cancelledOrder.delivery.status,

            "delivery_review"
        );

        assert.equal(

            cancelledOrder.status,

            "preparing"
        );

        assert.equal(

            cancelledOrder.paymentStatus,

            "paid"
        );

        assert.equal(

            cancelledOrder.total,

            28.38
        );

        assert.equal(

            cancelledOrder.deliveryFee,

            8.38
        );

        approve(
            "Cancelamento preserva pagamento e pedido"
        );

        await cancelService.cancel(cancelInput);

        await cancelFixture.dispatch();

        assert.equal(deleteCalls, 1);

        assert.equal(cancelFixture.requests(), 1);

        approve(
            "Cancelamento nao libera novo POST ou DELETE"
        );

        // =====================================
        // CANCELAMENTO INCERTO
        // =====================================

        const uncertainCancel =
            createFixture(ids[4]);

        const uncertainRegistration =
            await uncertainCancel.dispatch();

        let uncertainDeleteCalls = 0;

        let uncertainGetCalls = 0;

        let uncertainStatus =
            "ASSIGNING_DRIVER";

        const uncertainTransport =
            createLalamoveOrderTransport({

                env: uncertainCancel.env,

                async fetchImpl(url, options) {

                    if (options.method === "DELETE") {

                        uncertainDeleteCalls++;

                        throw new Error(
                            "Synthetic cancellation timeout"
                        );
                    }

                    assert.equal(
                        options.method,
                        "GET"
                    );

                    uncertainGetCalls++;

                    return {

                        status: 200,

                        async json() {

                            return {

                                data: {

                                    orderId:
                                        uncertainCancel.providerOrderId,

                                    quotationId:
                                        uncertainRegistration.delivery.quoteId,

                                    status:
                                        uncertainStatus,

                                    priceBreakdown: {

                                        total: "8.38",

                                        currency: "BRL"
                                    }
                                }
                            };
                        }
                    };
                }
            });

        const uncertainService =
            createLalamoveCancellationService({

                mongoose,

                Order,

                Delivery,

                env: uncertainCancel.env,

                transport: uncertainTransport
            });

        const uncertainInput = {

            orderId: ids[4],

            storeId
        };

        await assert.rejects(

            uncertainService.cancel(uncertainInput),

            {

                code:
                    "LALAMOVE_CANCELLATION_REQUIRES_REVIEW"
            }
        );

        const pendingCancellation =
            await Delivery.findOne({

                order: ids[4]
            }).lean();

        assert.ok(

            pendingCancellation
                .lalamoveCancellationRequestedAt
        );

        assert.equal(

            pendingCancellation.reviewReason,

            "lalamove_cancellation_pending"
        );

        approve(
            "Timeout preserva intencao de cancelamento"
        );

        const repeatedCancellation =
            await uncertainService.cancel(
                uncertainInput
            );

        assert.equal(

            repeatedCancellation.alreadyRequested,

            true
        );

        assert.equal(uncertainDeleteCalls, 1);

        assert.equal(uncertainGetCalls, 1);

        approve(
            "Cancelamento incerto nao recebe novo DELETE"
        );

        const recoverySync =
            createLalamoveSyncService({

                mongoose,

                Order,

                Delivery,

                env: uncertainCancel.env,

                transport: uncertainTransport
            });

        const stillPending =
            await recoverySync.sync(
                uncertainInput
            );

        assert.equal(

            stillPending.reviewReason,

            "lalamove_cancellation_pending"
        );

        approve(
            "Consulta sem confirmacao preserva bloqueio"
        );

        uncertainStatus = "CANCELED";

        const reconciled =
            await recoverySync.sync(
                uncertainInput
            );

        assert.equal(

            reconciled.providerStatus,

            "CANCELED"
        );

        assert.equal(

            reconciled.reviewReason,

            "lalamove_cancellation_confirmed"
        );

        assert.equal(uncertainDeleteCalls, 1);

        await uncertainCancel.dispatch();

        assert.equal(

            uncertainCancel.requests(),

            1
        );

        approve(
            "Reconciliacao por GET sem novo cancelamento"
        );

        // =====================================
        // AMBIENTE COMERCIAL
        // =====================================

        const production =
            createFixture(ids[4]);

        production.env.NODE_ENV =
            "production";

        await assert.rejects(

            production.dispatch(),

            {

                code:
                    "LALAMOVE_DISPATCH_ENVIRONMENT_BLOCKED"
            }
        );

        assert.equal(

            production.requests(),

            0
        );

        assert.equal(

            production.quotes(),

            0
        );

        approve(
            "Ambiente comercial bloqueado"
        );

        // =====================================
        // PEDIDO NAO AUTORIZADO
        // =====================================

        const unauthorized =
            createFixture(ids[4]);

        unauthorized.env
            .LALAMOVE_APPROVAL_ORDER_ID =
                String(ids[0]);

        await assert.rejects(

            unauthorized.dispatch(),

            {

                code:
                    "LALAMOVE_DISPATCH_ENVIRONMENT_BLOCKED"
            }
        );

        assert.equal(

            unauthorized.requests(),

            0
        );

        approve(
            "Pedido fora da homologacao bloqueado"
        );

        assert.equal(

            externalRequests,

            0
        );

        approve(
            "Nenhuma requisicao HTTP real realizada"
        );

        console.log(

            "\n[RESULTADO]",

            checks,

            "validacoes integradas aprovadas"
        );

    } finally {

        try {

            if (cleanup) {

                guardDatabase();

                const removedDeliveries =
                    await Delivery.collection.deleteMany({

                        store: storeId,

                        order: { $in: ids }
                    });

                const removedOrders =
                    await Order.collection.deleteMany({

                        store: storeId,

                        _id: { $in: ids }
                    });

                const removedStore =
                    await Store.collection.deleteOne({

                        _id: storeId
                    });

                assert.equal(

                    await Delivery.collection.countDocuments({

                        order: { $in: ids }
                    }),

                    0
                );

                assert.equal(

                    await Order.collection.countDocuments({

                        _id: { $in: ids }
                    }),

                    0
                );

                assert.equal(

                    await Store.collection.countDocuments({

                        _id: storeId
                    }),

                    0
                );

                console.log(

                    "[ROLLBACK] Entregas:",

                    removedDeliveries.deletedCount
                );

                console.log(

                    "[ROLLBACK] Pedidos:",

                    removedOrders.deletedCount
                );

                console.log(

                    "[ROLLBACK] Lojas:",

                    removedStore.deletedCount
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


require("dotenv").config({ quiet: true });

const mongoose = require("mongoose");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");

// =====================================
// AMBIENTE EXCLUSIVO DA SIMULAÇÃO
// =====================================

const TEST_DATABASE = "eskimo_approval_test";

const TEST_URI =
    "mongodb://127.0.0.1:27017/eskimo_approval_test";

const SOURCE_CHECKOUT_ID =
    "6b1420d693197dff0e6e3771";

const SIMULATION_ACCOUNT =
    "eskimo-local-simulation";

if (process.env.NODE_ENV === "production") {
    throw new Error(
        "Simulação proibida em produção."
    );
}

process.env.MONGODB_URI = TEST_URI;

process.env.PAYMENTS_V2_ENABLED = "true";

process.env.MP_TEST_MERCHANT_ACCOUNT =
    SIMULATION_ACCOUNT;

process.env.UBER_DELIVERY_TEST_ENABLED = "false";

// Impedir chamadas HTTP externas via fetch.

globalThis.fetch = async () => {
    throw new Error(
        "Chamadas externas bloqueadas durante a simulação."
    );
};

mongoose.set("autoIndex", false);
mongoose.set("autoCreate", false);

// =====================================
// MODELS
// =====================================

const Checkout = require("../models/checkouts");

const Order = require("../models/orders");

const Payment = require("../models/payments");

const PaymentAttempt = require(
    "../models/paymentAttempts"
);

const StoreProduct = require(
    "../models/storeProducts"
);

const StockMovement = require(
    "../models/stockMovements"
);

// =====================================
// SERVIÇOS REAIS DO SISTEMA
// =====================================

const {
    createOrderFromCheckout
} = require("../services/orders/orderService");

const {
    createPayment
} = require("../services/payments/paymentService");

const {
    createPaymentAttempt
} = require(
    "../services/payments/paymentAttemptService"
);

const {
    applyProviderResult
} = require(
    "../services/payments/paymentSyncService"
);

const {
    finalizePaidOrder
} = require(
    "../services/orders/orderFinalizationService"
);

// =====================================
// CONSULTAR ESTOQUE
// =====================================

async function getStockSnapshot(items) {

    const snapshot = [];

    for (const item of items) {

        const product =
            await StoreProduct.findById(
                item.storeProduct
            ).lean();

        assert.ok(
            product,
            "Produto não encontrado no estoque"
        );

        snapshot.push({

            id: String(product._id),

            name: item.name,

            quantity: item.quantity,

            stock: product.stock,

            reservedStock:
                product.reservedStock ?? 0
        });
    }

    return snapshot;
}

// =====================================
// EXECUTAR TESTE
// =====================================

async function main() {

    console.log(
        "\n=== ESKIMÓ - SIMULAÇÃO DE APROVAÇÃO ===\n"
    );

    await mongoose.connect(TEST_URI, {
        autoIndex: false,
        autoCreate: false,
        serverSelectionTimeoutMS: 10000
    });

    assert.equal(
        mongoose.connection.db.databaseName,
        TEST_DATABASE,
        "Banco de dados não autorizado"
    );

    console.log(
        "[OK] Banco isolado conectado"
    );

    const storeId = process.env.MP_TEST_STORE_ID;

    const clientId =
        process.env.MP_TEST_BUYER_CLIENT_ID;

    assert.ok(
        mongoose.isValidObjectId(storeId),
        "Loja de teste inválida"
    );

    assert.ok(
        mongoose.isValidObjectId(clientId),
        "Cliente de teste inválido"
    );

    // =====================================
    // IMPEDIR SIMULAÇÕES DUPLICADAS
    // =====================================

    const previousSimulation =
        await PaymentAttempt.exists({

            merchantAccount:
                SIMULATION_ACCOUNT
        });

    assert.ok(
        !previousSimulation,
        "Já existe uma simulação neste banco"
    );

    // =====================================
    // REUTILIZAR CHECKOUT CANCELADO
    // SOMENTE COMO MODELO
    // =====================================

    const source = await Checkout.findOne({

        _id: SOURCE_CHECKOUT_ID,

        client: clientId,

        store: storeId,

        status: "cancelled"

    }).lean();

    assert.ok(
        source,
        "Checkout original cancelado não encontrado"
    );

    const runId = randomUUID();

    const expiresAt =
        new Date(Date.now() + 15 * 60 * 1000);

    const stockBefore =
        await getStockSnapshot(
            source.cartCalculation.items
        );

    console.log("\n=== ESTOQUE INICIAL ===");

    console.table(stockBefore);

    // =====================================
    // NOVO CHECKOUT FICTÍCIO
    // =====================================

    const checkout = await Checkout.create({

        client: source.client,

        store: source.store,

        channel: "online",

        requestId: runId,

        requestHash:
            `local-simulation:${runId}`,

        customerSnapshot: {

            name: "CLIENTE - TESTE SIMULADO",

            phone:
                source.customerSnapshot.phone
        },

        cartCalculation:
            source.cartCalculation,

        amountInCents:
            source.amountInCents,

        currency: "BRL",

        fulfillmentMethod: "delivery",

        addressId: source.addressId,

        deliveryAddress:
            source.deliveryAddress,

        delivery: {

            provider:
                source.delivery.provider,

            quoteId:
                `SIMULATED-${runId}`,

            expiresAt,

            feeInCents:
                source.delivery.feeInCents
        },

        status: "open",

        expiresAt
    });

    console.log(
        "[OK] Checkout fictício criado"
    );

    console.log(
        "Checkout ID:",
        String(checkout._id)
    );

    // =====================================
    // CRIAR PEDIDO E RESERVAR ESTOQUE
    // =====================================

    const order =
        await createOrderFromCheckout({

            checkoutId: checkout._id,

            clientId,

            storeId
        });

    assert.equal(
        order.status,
        "pending"
    );

    assert.equal(
        order.stockReservation.status,
        "reserved"
    );

    console.log(
        "[OK] Pedido criado"
    );

    console.log(
        "Order ID:",
        String(order._id)
    );

    const stockReserved =
        await getStockSnapshot(order.items);

    for (let i = 0; i < stockBefore.length; i++) {

        assert.equal(
            stockReserved[i].stock,
            stockBefore[i].stock
        );

        assert.equal(
            stockReserved[i].reservedStock,

            stockBefore[i].reservedStock +
                stockBefore[i].quantity
        );
    }

    console.log(
        "[OK] Reserva de estoque validada"
    );

    console.table(stockReserved);

    // =====================================
    // CRIAR REGISTROS FINANCEIROS
    // =====================================

    const requestId =
        `checkout:${checkout._id}`;

    const payment = await createPayment({

        orderId: order._id,

        storeId,

        requestId,

        method: "pix",

        amountInCents:
            checkout.amountInCents
    });

    const attempt =
        await createPaymentAttempt({

            orderId: order._id,

            storeId,

            paymentId: payment._id,

            requestId,

            provider: "mercado_pago"
        });

    console.log(
        "[OK] Registros financeiros criados"
    );

    // =====================================
    // RESPOSTA FICTÍCIA DO PROVEDOR
    // =====================================

    const approvedAt = new Date();

    const providerResult = {

        providerPaymentId:
            `LOCAL-SIMULATION-${runId}`,

        externalReference:
            attempt.externalReference,

        amountInCents:
            attempt.amountInCents,

        currency: "BRL",

        status: "approved",

        providerStatus: "approved",

        statusDetail:
            "local_simulation",

        refundedAmountInCents: 0,

        approvedAt,

        providerUpdatedAt:
            approvedAt,

        expiresAt:
            attempt.expiresAt,

        pix: {

            qrCode: null,

            qrCodeBase64: null,

            ticketUrl: null
        }
    };

    const syncParams = {

        orderId: order._id,

        storeId,

        paymentId: payment._id,

        attemptId: attempt._id,

        providerResult
    };

    await applyProviderResult(syncParams);

    console.log(
        "[OK] Aprovação fictícia sincronizada"
    );

    // =====================================
    // FINALIZAR PEDIDO
    // =====================================

    await finalizePaidOrder({

        orderId: order._id,

        storeId
    });

    const finalOrder =
        await Order.findById(order._id);

    const finalPayment =
        await Payment.findById(payment._id);

    const finalAttempt =
        await PaymentAttempt.findById(
            attempt._id
        );

    const finalCheckout =
        await Checkout.findById(checkout._id);

    assert.equal(
        finalOrder.status,
        "confirmed"
    );

    assert.equal(
        finalOrder.paymentStatus,
        "paid"
    );

    assert.equal(
        finalOrder.stockReservation.status,
        "consumed"
    );

    assert.equal(
        finalPayment.status,
        "approved"
    );

    assert.equal(
        finalAttempt.status,
        "approved"
    );

    assert.equal(
        finalAttempt.active,
        false
    );

    assert.equal(
        finalCheckout.status,
        "completed"
    );

    // =====================================
    // VALIDAR BAIXA DE ESTOQUE
    // =====================================

    const stockAfter =
        await getStockSnapshot(order.items);

    for (let i = 0; i < stockBefore.length; i++) {

        assert.equal(
            stockAfter[i].stock,

            stockBefore[i].stock -
                stockBefore[i].quantity
        );

        assert.equal(
            stockAfter[i].reservedStock,

            stockBefore[i].reservedStock
        );
    }

    const movements =
        await StockMovement.countDocuments({

            order: order._id,

            type: "sale"
        });

    assert.equal(
        movements,
        order.items.length
    );

    console.log(
        "[OK] Baixa definitiva validada"
    );

    console.table(stockAfter);

    // =====================================
    // SIMULAR NOTIFICAÇÃO REPETIDA
    // =====================================

    await applyProviderResult(syncParams);

    await finalizePaidOrder({

        orderId: order._id,

        storeId
    });

    const stockAfterReplay =
        await getStockSnapshot(order.items);

    assert.deepEqual(
        stockAfterReplay,
        stockAfter
    );

    const movementsAfterReplay =
        await StockMovement.countDocuments({

            order: order._id,

            type: "sale"
        });

    assert.equal(
        movementsAfterReplay,
        movements
    );

    console.log(
        "[OK] Aprovação repetida não duplicou a baixa"
    );

    // =====================================
    // RESULTADO FINAL
    // =====================================

    console.log("\n=== RESULTADO FINAL ===\n");

    console.log({

        database: TEST_DATABASE,

        simulation: true,

        orderId: String(order._id),

        checkoutStatus:
            finalCheckout.status,

        orderStatus:
            finalOrder.status,

        paymentStatus:
            finalOrder.paymentStatus,

        reservationStatus:
            finalOrder.stockReservation.status,

        stockMovements: movements,

        duplicateStockMovements: 0
    });

    console.log(
        "\nSIMULAÇÃO CONCLUÍDA COM SUCESSO"
    );
}

main()
    .catch(error => {

        console.error(
            "\n[ERRO]",
            error.message
        );

        console.error(
            "Simulação interrompida. " +
            "Não execute novamente sem verificar o banco."
        );

        process.exitCode = 1;

    })
    .finally(async () => {

        await mongoose.disconnect();
    });

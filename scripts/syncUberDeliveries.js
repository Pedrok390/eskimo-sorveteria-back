
require("dotenv").config();

const mongoose = require("mongoose");

const {
    setTimeout: sleep
} = require("node:timers/promises");

const Delivery = require("../models/deliveries");

const {
    validateUberEnvironment
} = require("../services/uber/uberDeliveries");

const {
    syncOrderDelivery
} = require("../services/orders/orderDeliveryService");

const POLLING_INTERVAL = 30000;

let stopping = false;

process.on("SIGINT", () => {
    stopping = true;
});

process.on("SIGTERM", () => {
    stopping = true;
});

// =====================================
// SINCRONIZAR ENTREGAS ATIVAS
// =====================================

async function syncActiveDeliveries() {
    const account =
        validateUberEnvironment();

    const storeId =
        process.env.MP_TEST_STORE_ID;

    if (!mongoose.isValidObjectId(storeId)) {
        throw new Error(
            "Loja de teste não configurada"
        );
    }

    const cursor = Delivery.find({
        store: storeId,
        provider: "uber_direct",
        providerAccount: account,
        environment: "test",
        providerDeliveryId: {
            $type: "string"
        },
        providerStatus: {
            $nin: [
                "delivered",
                "canceled",
                "returned"
            ]
        }
    })
        .select("_id order store")
        .sort({ lastSyncedAt: 1 })
        .lean()
        .cursor();

    try {
        for await (const delivery of cursor) {
            if (stopping) break;

            try {
                await syncOrderDelivery({
                    orderId: delivery.order,
                    storeId: delivery.store
                });

                console.log(
                    "Entrega sincronizada",
                    String(delivery._id)
                );

            } catch (error) {
                console.error(
                    "Falha ao sincronizar entrega",
                    {
                        deliveryId:
                            String(delivery._id),
                        errorName: error.name
                    }
                );
            }

            // Evitar uma sequência rápida de chamadas.

            await sleep(1000);
        }
    } finally {
        await cursor.close();
    }
}

// =====================================
// EXECUTAR WORKER
// =====================================

async function main() {
    validateUberEnvironment();

    if (!process.env.MONGODB_URI) {
        throw new Error(
            "MONGODB_URI não configurada"
        );
    }

    const watchMode =
        process.argv.includes("--watch");

    try {
        await mongoose.connect(
            process.env.MONGODB_URI
        );

        await Delivery.createIndexes();

        do {
            await syncActiveDeliveries();

            if (!watchMode || stopping) {
                break;
            }

            await sleep(POLLING_INTERVAL);

        } while (!stopping);

    } finally {
        await mongoose.disconnect();
    }
}

main().catch(error => {
    console.error(
        "Erro no worker de entregas",
        {
            errorName: error.name
        }
    );

    process.exitCode = 1;
});


require("dotenv").config();

const mongoose = require("mongoose");

const {
    setTimeout: sleep
} = require("node:timers/promises");

const WebhookEvent = require(
    "../models/webhookEvents"
);

const {
    processNextWebhook
} = require(
    "../services/webhooks/webhookWorker"
);

const POLLING_INTERVAL = 2000;

const ERROR_INTERVAL = 10000;

const MAX_EVENTS_PER_ROUND = 20;

let stopping = false;

// =====================================
// ENCERRAMENTO SEGURO
// =====================================

process.on("SIGINT", () => {
    stopping = true;
});

process.on("SIGTERM", () => {
    stopping = true;
});

// =====================================
// VALIDAR CONFIGURAÇÃO
// =====================================

function validateConfiguration() {
    if (
        process.env.PAYMENTS_V2_ENABLED !== "true" ||

        !process.env.MONGODB_URI ||

        !process.env.MP_TEST_ACCESS_TOKEN ||

        !process.env.MP_TEST_MERCHANT_ACCOUNT ||

        !mongoose.isValidObjectId(
            process.env.MP_TEST_STORE_ID
        ) ||

        !/^\d+$/.test(
            process.env.MP_TEST_COLLECTOR_ID || ""
        )
    ) {
        throw new Error(
            "Processamento V2 indisponível"
        );
    }
}

// =====================================
// PROCESSAR FILA
// =====================================

async function processWebhookBatch() {
    let processedCount = 0;

    for (
        let i = 0;
        i < MAX_EVENTS_PER_ROUND;
        i++
    ) {
        if (stopping) break;

        const processed =
            await processNextWebhook();

        if (!processed) break;

        processedCount++;
    }

    return processedCount;
}

// =====================================
// EXECUTAR WORKER
// =====================================

async function main() {
    validateConfiguration();

    const watchMode =
        process.argv.includes("--watch");

    try {
        await mongoose.connect(
            process.env.MONGODB_URI
        );

        await WebhookEvent.createIndexes();

        console.log(
            watchMode
                ? "Worker de pagamentos iniciado em modo contínuo."
                : "Processando fila de pagamentos."
        );

        do {
            let delay = POLLING_INTERVAL;

            try {
                const count =
                    await processWebhookBatch();

                if (count > 0) {
                    console.log(
                        "Eventos tratados nesta rodada:",
                        count
                    );
                }

                // Se ainda houver muitos eventos,
                // começar a próxima rodada rapidamente.

                if (count === MAX_EVENTS_PER_ROUND) {
                    delay = 250;
                }

            } catch (error) {
                console.error(
                    "Falha na fila de pagamentos",
                    {
                        errorName: error.name
                    }
                );

                if (!watchMode) {
                    throw error;
                }

                delay = ERROR_INTERVAL;
            }

            if (!watchMode || stopping) {
                break;
            }

            await sleep(delay);

        } while (!stopping);

    } finally {
        await mongoose.disconnect();

        console.log(
            "Worker de pagamentos encerrado."
        );
    }
}

// =====================================
// INICIAR
// =====================================

main().catch(error => {
    console.error(
        "Erro no worker de pagamentos",
        {
            errorName: error.name
        }
    );

    process.exitCode = 1;
});

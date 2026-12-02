
require("dotenv").config();

const mongoose = require("mongoose");

const WebhookEvent = require(
    "../models/webhookEvents"
);

const {
    processNextWebhook
} = require(
    "../services/webhooks/webhookWorker"
);

async function main() {

    if (
        process.env.PAYMENTS_V2_ENABLED !== "true"
    ) {

        throw new Error(
            "Processamento V2 desativado"
        );
    }

    try {

        await mongoose.connect(

            process.env.MONGODB_URI

        );

        await WebhookEvent.init();

        // PROCESSAR ATÉ 20 EVENTOS POR EXECUÇÃO.

        for (let i = 0; i < 20; i++) {

            const processed =
                await processNextWebhook();

            if (!processed) {

                break;
            }
        }

    } finally {

        await mongoose.disconnect();

    }
}

main().catch(error => {

    console.error(

        "Erro no worker de pagamentos",

        {
            errorName: error.name
        }
    );

    process.exitCode = 1;

});

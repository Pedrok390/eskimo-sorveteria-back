
const {
    randomUUID
} = require("node:crypto");

const WebhookEvent = require(
    "../../models/webhookEvents"
);

const {
    processMercadoPagoWebhook
} = require("./mercadoPagoWebhookService");

// =====================================
// PROCESSAR PRÓXIMO EVENTO
// =====================================

async function processNextWebhook() {

    if (
        process.env.PAYMENTS_V2_ENABLED !== "true" ||

        !process.env.MP_TEST_MERCHANT_ACCOUNT
    ) {

        return false;
    }

    const now = new Date();

    const leaseToken = randomUUID();

    // RESERVAR EVENTO PARA PROCESSAMENTO.

    const event =
        await WebhookEvent.findOneAndUpdate(

            {
                provider: "mercado_pago",

                environment: "test",

                merchantAccount:
                    process.env.MP_TEST_MERCHANT_ACCOUNT,

                $or: [

                    {
                        status: "pending",

                        nextAttemptAt: {
                            $lte: now
                        }
                    },

                    {
                        status: "processing",

                        leaseUntil: {
                            $lte: now
                        }
                    }

                ]
            },

            {
                $set: {

                    status: "processing",

                    leaseToken,

                    leaseUntil: new Date(
                        Date.now() + 120000
                    )

                },

                $inc: {
                    attempts: 1
                }
            },

            {
                new: true,

                sort: {
                    createdAt: 1
                }
            }
        );

    if (!event) {

        return false;
    }

    // GARANTIR QUE APENAS O WORKER
    // RESPONSÁVEL ALTERE O EVENTO.

    const filter = {

        _id: event._id,

        status: "processing",

        leaseToken

    };

    try {

        const outcome =
            await processMercadoPagoWebhook(
                event
            );

        await WebhookEvent.updateOne(

            filter,

            {
                $set: {

                    status: "processed",

                    processedAt: new Date(),

                    outcome,

                    leaseToken: null,

                    leaseUntil: null,

                    lastError: null

                }
            }
        );

    } catch (error) {

        // AGUARDAR ANTES DE TENTAR NOVAMENTE.

        const retryDelay = Math.min(

            300000,

            5000 * (
                2 ** Math.min(event.attempts, 6)
            )

        );

        await WebhookEvent.updateOne(

            filter,

            {
                $set: {

                    status: "pending",

                    nextAttemptAt: new Date(
                        Date.now() + retryDelay
                    ),

                    leaseToken: null,

                    leaseUntil: null,

                    lastError:
                        error.name || "ProcessingError"

                }
            }
        );

        console.error(

            "Falha no processamento de webhook",

            {
                eventId: String(event._id),

                errorName: error.name,

                attempts: event.attempts
            }

        );
    }

    return true;
}

module.exports = {

    processNextWebhook

};

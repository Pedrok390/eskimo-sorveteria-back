const { verifyMercadoPagoSignature } = require("../utils/mercadoPagoWebhookSignature");


const {

    createHash,

    createHmac,

    timingSafeEqual

} = require("node:crypto");

const WebhookEvent = require(
    "../models/webhookEvents"
);

// =====================================
// VALIDAR ASSINATURA
// =====================================

function validateSignature(req) {

    return verifyMercadoPagoSignature(

        req,

        process.env.MP_TEST_WEBHOOK_SECRET

    );
}

// =====================================
// RECEBER NOTIFICAÇÃO V2
// =====================================

module.exports.handleMercadoPagoWebhookV2 =
    async (req, res) => {

        try {

            if (
                process.env.PAYMENTS_V2_ENABLED !== "true" ||

                !process.env.MP_TEST_WEBHOOK_SECRET ||

                !process.env.MP_TEST_MERCHANT_ACCOUNT
            ) {
                return res.sendStatus(503);
            }

            const notification =
                validateSignature(req);

            if (!notification) {

                return res.sendStatus(401);
            }

            if (req.body?.type !== "payment") {

                return res.sendStatus(200);
            }

            const filter = {

                provider: "mercado_pago",

                environment: "test",

                merchantAccount:
                    process.env.MP_TEST_MERCHANT_ACCOUNT,

                eventKey:
                    notification.eventKey
            };

            await WebhookEvent.updateOne(

                filter,

                {
                    $setOnInsert: {

                        ...filter,

                        providerPaymentId:
                            notification.paymentId,

                        status: "pending",

                        nextAttemptAt: new Date()

                    }
                },

                {
                    upsert: true,

                    runValidators: true
                }
            );

            return res.sendStatus(200);

        } catch (error) {

            if (error.code === 11000) {

                return res.sendStatus(200);
            }

            console.error(

                "Erro ao registrar webhook V2",

                {
                    errorName: error.name
                }

            );

            return res.sendStatus(500);
        }
    };

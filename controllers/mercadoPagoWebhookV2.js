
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

    const secret =
        process.env.MP_TEST_WEBHOOK_SECRET;

    const signature =
        req.get("x-signature");

    const requestId =
        req.get("x-request-id");

    const paymentId =
        req.query["data.id"];

    if (
        !secret ||
        !signature ||
        !requestId ||
        requestId.length > 200 ||
        typeof paymentId !== "string" ||
        !/^\d{1,30}$/.test(paymentId)
    ) {
        return null;
    }

    let ts = "";

    let receivedHash = "";

    for (const part of signature.split(",")) {

        const [key, value] =
            part.trim().split("=");

        if (key === "ts") {
            ts = value;
        }

        if (key === "v1") {
            receivedHash = value;
        }
    }

    if (
        !/^\d+$/.test(ts) ||
        !/^[a-f0-9]{64}$/i.test(receivedHash)
    ) {
        return null;
    }

    const manifest =

        `id:${paymentId};` +

        `request-id:${requestId};` +

        `ts:${ts};`;

    const calculatedHash = createHmac(

        "sha256",

        secret

    )
        .update(manifest)
        .digest("hex");

    const valid = timingSafeEqual(

        Buffer.from(calculatedHash, "hex"),

        Buffer.from(receivedHash, "hex")

    );

    if (!valid) {
        return null;
    }

    return {

        paymentId,

        eventKey: createHash("sha256")
            .update(manifest)
            .digest("hex")

    };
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

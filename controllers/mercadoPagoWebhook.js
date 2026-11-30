
const {
    createHmac,
    timingSafeEqual
} = require("node:crypto");

const PixCheckout = require(
    "../models/pixCheckouts"
);

const {
    getPixPayment
} = require("../services/payments/mercadoPagoPix");

const {
    syncPixPayment
} = require("../services/payments/syncPixPayment");

// =====================================
// VALIDAR ASSINATURA DO WEBHOOK
// =====================================

function validateSignature(req) {

    const secret =
        process.env.MP_WEBHOOK_SECRET;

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
        typeof paymentId !== "string" ||
        !/^\d+$/.test(paymentId)
    ) {
        return false;
    }

    let ts = "";
    let receivedHash = "";

    for (const part of signature.split(",")) {

        const [key, value] = part.trim()
            .split("=");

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
        return false;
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

    return timingSafeEqual(
        Buffer.from(calculatedHash, "hex"),
        Buffer.from(receivedHash, "hex")
    );
}

// =====================================
// RECEBER NOTIFICAÇÃO
// =====================================

module.exports.handleMercadoPagoWebhook =
    async (req, res) => {

    try {

        if (!process.env.MP_WEBHOOK_SECRET) {
            return res.sendStatus(503);
        }

        // Impedir notificações não autenticadas.

        if (!validateSignature(req)) {
            return res.sendStatus(401);
        }

        // Processar somente pagamentos.

        if (req.body?.type !== "payment") {
            return res.sendStatus(200);
        }

        const paymentId =
            req.query["data.id"];

        // Consultar diretamente o Mercado Pago.

        const payment =
            await getPixPayment(paymentId);

        const reference =
            String(payment.externalReference || "");

        // Ignorar pagamentos não relacionados
        // ao nosso catálogo.

        if (!/^eskimo:[a-f0-9]{24}$/i.test(reference)) {
            return res.sendStatus(200);
        }

        const checkoutId =
            reference.split(":")[1];

        const checkout =
            await PixCheckout.findById(
                checkoutId
            );

        // A criação pode ainda estar em andamento.
        // Não confirmar recebimento prematuramente.

        if (!checkout?.payment?.paymentId) {
            return res.sendStatus(503);
        }

        // Validar e sincronizar a cobrança.

        await syncPixPayment(
            checkout,
            payment
        );

        return res.sendStatus(200);

    } catch (error) {

        console.error(
            "Falha ao processar webhook Mercado Pago",
            {
                errorName: error.name,
                providerStatus:
                    error.providerStatus || null
            }
        );

        return res.sendStatus(500);
    }
};

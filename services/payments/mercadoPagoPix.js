
const API_BASE = "https://api.mercadopago.com";

const {
    normalizeCpf,
    isValidCpf
} = require("../../utils/cpf");

// =====================================
// CREDENCIAL PRIVADA
// =====================================

function getAccessToken() {
    const token = process.env.MP_ACCESS_TOKEN;

    if (!token) {
        throw new Error(
            "MP_ACCESS_TOKEN não configurado no .env"
        );
    }

    return token;
}

// =====================================
// COMUNICAÇÃO COM O MERCADO PAGO
// =====================================

async function mercadoPagoRequest(
    path,
    { method = "GET", body, idempotencyKey } = {}
) {
    const headers = {
        Authorization: `Bearer ${getAccessToken()}`,
        Accept: "application/json"
    };

    if (body !== undefined) {
        headers["Content-Type"] = "application/json";
    }

    if (idempotencyKey) {
        headers["X-Idempotency-Key"] = idempotencyKey;
    }

    let response;

    try {
        response = await fetch(`${API_BASE}${path}`, {
            method,
            headers,
            body: body !== undefined
                ? JSON.stringify(body)
                : undefined,
            signal: AbortSignal.timeout(15000)
        });
    } catch {
        throw new Error(
            "Falha na comunicação com o Mercado Pago"
        );
    }

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {

        console.error("========== ERRO MERCADO PAGO ==========");

        console.error({
            httpStatus: response.status,
            error: data.error,
            causes: Array.isArray(data.cause)
                ? data.cause.map(cause => ({
                    code: cause.code
                }))
                : []
        });

        console.error("=======================================");

        const error = new Error(
            "O Mercado Pago não conseguiu processar a solicitação"
        );

        error.statusCode = 502;
        error.providerStatus = response.status;
        error.providerCode = data.error || null;

        throw error;
    }

    return data;
}

// =====================================
// CRIAR COBRANÇA PIX
// =====================================

// Chamar somente depois que o backend
// validar o pedido, o cliente e o frete.

async function createPixPayment({
    amountInCents,
    email,
    cpf,
    externalReference,
    idempotencyKey
}) {
    if (
        !Number.isSafeInteger(amountInCents) ||
        amountInCents <= 0
    ) {
        throw new Error("Valor da cobrança inválido");
    }

    const normalizedEmail = String(email || "")
        .trim()
        .toLowerCase();

    const normalizedCpf = normalizeCpf(cpf);

    if (
        !normalizedEmail.includes("@") ||
        !isValidCpf(normalizedCpf)
    ) {
        throw new Error(
            "E-mail ou CPF do pagador inválido"
        );
    }

    if (
        !externalReference ||
        !idempotencyKey
    ) {
        throw new Error(
            "Identificadores do pagamento obrigatórios"
        );
    }

    const amount = Number(
        (amountInCents / 100).toFixed(2)
    );

    const expiresAt = new Date(
        Date.now() + 31 * 60 * 1000
    ).toISOString();

    const body = {
        transaction_amount: amount,
        description: "Pedido Eskimó Sorveteria",
        payment_method_id: "pix",
        external_reference: String(externalReference),
        date_of_expiration: expiresAt,

        payer: {
            email: normalizedEmail,
            identification: {
                type: "CPF",
                number: normalizedCpf
            }
        }
    };

    if (process.env.MP_WEBHOOK_URL) {
        body.notification_url = process.env.MP_WEBHOOK_URL;
    }

    const payment = await mercadoPagoRequest(
        "/v1/payments",
        {
            method: "POST",
            body,
            idempotencyKey
        }
    );

    const transaction =
        payment.point_of_interaction
            ?.transaction_data || {};

    if (
        !payment.id ||
        !transaction.qr_code
    ) {
        throw new Error(
            "O Mercado Pago não retornou um Pix válido"
        );
    }

    return {
        provider: "mercado_pago",
        paymentId: String(payment.id),
        status: payment.status,
        amount: payment.transaction_amount,
        externalReference: payment.external_reference,

        qrCode: transaction.qr_code,

        qrCodeBase64:
            transaction.qr_code_base64 || null,

        ticketUrl:
            transaction.ticket_url || null,

        expiresAt:
            payment.date_of_expiration || expiresAt
    };
}

// =====================================
// CONSULTAR STATUS DO PAGAMENTO
// =====================================


async function getPixPayment(paymentId) {
    const id = String(paymentId);

    if (!/^\d+$/.test(id)) {
        throw new Error(
            "ID de pagamento inválido"
        );
    }

    const payment = await mercadoPagoRequest(
        `/v1/payments/${id}`
    );

    return {
        provider: "mercado_pago",

        paymentId: String(payment.id),

        status: payment.status,

        statusDetail: payment.status_detail,

        amount: payment.transaction_amount,

        refundedAmount:
            payment.transaction_amount_refunded || 0,

        currency: payment.currency_id,

        externalReference:
            payment.external_reference,

        paymentMethod:
            payment.payment_method_id,

        approvedAt:
            payment.date_approved || null,

        updatedAt:
            payment.date_last_updated || null
    };
}

module.exports = {
    getPixPayment,
    createPixPayment
}
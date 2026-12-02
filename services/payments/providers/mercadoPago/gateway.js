
const API_BASE = "https://api.mercadopago.com";

const {
    normalizeCpf,
    isValidCpf
} = require("../../../../utils/cpf");

// =====================================
// CONFIGURAÇÃO
// =====================================

function getConfiguration() {

    if (process.env.PAYMENTS_V2_ENABLED !== "true") {
        throw new Error(
            "Novo processamento de pagamentos desativado"
        );
    }

    const accessToken =
        process.env.MP_TEST_ACCESS_TOKEN;

    const collectorId =
        process.env.MP_TEST_COLLECTOR_ID;

    if (
        !accessToken ||
        !collectorId ||
        !/^\d+$/.test(collectorId)
    ) {
        throw new Error(
            "Credenciais de teste não configuradas"
        );
    }

    return {
        accessToken,
        collectorId
    };
}

// =====================================
// REQUISIÇÕES HTTP
// =====================================

async function mercadoPagoRequest(
    path,
    {
        method = "GET",
        body,
        idempotencyKey
    } = {}
) {

    const { accessToken } = getConfiguration();

    const headers = {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json"
    };

    if (body !== undefined) {
        headers["Content-Type"] =
            "application/json";
    }

    if (idempotencyKey) {
        headers["X-Idempotency-Key"] =
            idempotencyKey;
    }

    const response = await fetch(
        `${API_BASE}${path}`,
        {
            method,
            headers,

            body: body !== undefined
                ? JSON.stringify(body)
                : undefined,

            signal: AbortSignal.timeout(15000)
        }
    );

    const data = await response.json();

    if (!response.ok) {

        const error = new Error(
            "Falha no processamento do Mercado Pago"
        );

        error.statusCode = 502;
        error.providerStatus = response.status;

        throw error;
    }

    return data;
}

// =====================================
// NORMALIZAR RESPOSTA
// =====================================

function mapPayment(payment) {

    const { collectorId } = getConfiguration();

    if (
        !payment.id ||
        String(payment.collector_id) !== collectorId ||
        payment.live_mode !== false
    ) {
        throw new Error(
            "Conta ou ambiente do pagamento incompatível"
        );
    }

    const transaction =
        payment.point_of_interaction
            ?.transaction_data || {};

    return {

        provider: "mercado_pago",

        paymentId: String(payment.id),

        status: payment.status,

        statusDetail: payment.status_detail,

        amount: payment.transaction_amount,

        refundedAmount:
            payment.transaction_amount_refunded ?? 0,

        currency: payment.currency_id,

        paymentMethod:
            payment.payment_method_id,

        externalReference:
            payment.external_reference,

        liveMode: payment.live_mode,

        approvedAt:
            payment.date_approved || null,

        updatedAt:
            payment.date_last_updated || null,

        expiresAt:
            payment.date_of_expiration || null,

        qrCode:
            transaction.qr_code || null,

        qrCodeBase64:
            transaction.qr_code_base64 || null,

        ticketUrl:
            transaction.ticket_url || null
    };
}

// =====================================
// CRIAR PAGAMENTO PIX
// =====================================

async function createPixPayment({

    amountInCents,
    email,
    cpf,
    externalReference,
    idempotencyKey,
    expiresAt

}) {

    const normalizedCpf =
        normalizeCpf(cpf);

    const normalizedEmail =
        String(email || "").trim().toLowerCase();

    if (
        !Number.isSafeInteger(amountInCents) ||
        amountInCents <= 0 ||
        !normalizedEmail.includes("@") ||
        !isValidCpf(normalizedCpf) ||
        !externalReference ||
        !idempotencyKey
    ) {
        throw new Error(
            "Dados da cobrança inválidos"
        );
    }

    const expiration = Date.parse(expiresAt);

    if (
        !Number.isFinite(expiration) ||
        expiration - Date.now() < 31 * 60 * 1000
    ) {
        throw new Error(
            "Prazo de expiração insuficiente"
        );
    }

    const body = {

        transaction_amount:
            amountInCents / 100,

        description:
            "Pedido Eskimó Sorveteria",

        payment_method_id:
            "pix",

        external_reference:
            externalReference,

        date_of_expiration:
            expiresAt,

        payer: {

            email: normalizedEmail,

            identification: {

                type: "CPF",

                number: normalizedCpf
            }
        }
    };

    const payment = await mercadoPagoRequest(
        "/v1/payments",
        {
            method: "POST",
            body,
            idempotencyKey
        }
    );

    return mapPayment(payment);
}

// =====================================
// CONSULTAR PAGAMENTO
// =====================================

async function getPixPayment(paymentId) {

    const id = String(paymentId);

    if (!/^\d+$/.test(id)) {
        throw new Error(
            "Identificador externo inválido"
        );
    }

    const payment = await mercadoPagoRequest(
        `/v1/payments/${id}`
    );

    return mapPayment(payment);
}

module.exports = {

    createPixPayment,

    getPixPayment

};

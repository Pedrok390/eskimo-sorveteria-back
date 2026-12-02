
const {
    getUberAccessToken
} = require("./uberAuth");

const {
    formatUberAddress
} = require("./uberQuotes");

const {
    toCents
} = require("../../utils/money");

const UBER_API_URL =
    "https://api.uber.com";

function uberError(message, statusCode = 409) {

    return Object.assign(
        new Error(message),
        { statusCode }
    );
}

// =====================================
// VALIDAR AMBIENTE
// =====================================

function validateUberEnvironment() {

    const customerId =
        process.env.UBER_TEST_CUSTOMER_ID;

    if (
        process.env.UBER_DELIVERY_TEST_ENABLED !== "true" ||

        process.env.PAYMENTS_V2_ENABLED !== "true" ||

        process.env.UBER_ENV !== "sandbox" ||

        !customerId ||

        customerId !== process.env.UBER_CUSTOMER_ID ||

        !process.env.UBER_CLIENT_ID ||

        !process.env.UBER_CLIENT_SECRET
    ) {

        throw uberError(
            "Entregas de teste indisponíveis",
            503
        );
    }

    return customerId;
}

// =====================================
// FORMATAR TELEFONE BRASILEIRO
// =====================================

function formatPhoneNumber(value) {

    let digits =
        String(value || "").replace(/\D/g, "");

    if ([10, 11].includes(digits.length)) {

        digits = `55${digits}`;
    }

    if (
        !/^55\d{10,11}$/.test(digits)
    ) {

        throw uberError(
            "Telefone inválido para entrega",
            400
        );
    }

    return `+${digits}`;
}

// =====================================
// REQUISIÇÕES À UBER
// =====================================

async function uberRequest(path, options = {}) {

    const customerId =
        validateUberEnvironment();

    const token =
        await getUberAccessToken();

    const response = await fetch(

        `${UBER_API_URL}/v1/customers/${encodeURIComponent(customerId)}${path}`,

        {
            method: options.method || "GET",

            headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json",
                Accept: "application/json"
            },

            ...(options.body
                ? {
                    body: JSON.stringify(options.body)
                }
                : {}),

            signal: AbortSignal.timeout(15000)
        }
    );

    let data;

    try {

        data = await response.json();

    } catch {

        throw uberError(
            "Resposta inválida da Uber",
            502
        );
    }

    if (!response.ok) {

        const error = uberError(
            "Não foi possível concluir a operação na Uber",
            502
        );

        error.providerStatus = response.status;

        throw error;
    }

    // Não aceitar entregas de produção neste fluxo.

    if (
        !data ||
        data.live_mode !== false
    ) {

        throw uberError(
            "Resposta incompatível com ambiente de teste",
            502
        );
    }

    return data;
}

// =====================================
// MONTAR SOLICITAÇÃO DE ENTREGA
// =====================================

function buildDeliveryPayload({

    order,

    store,

    quote,

    packageSize,

    idempotencyKey,

    externalReference

}) {

    validateUberEnvironment();

    if (
        ![
            "small",
            "medium",
            "large",
            "xlarge"
        ].includes(packageSize)
    ) {

        throw uberError(
            "Informe o tamanho da embalagem",
            400
        );
    }

    const expiresAt =
        new Date(quote.expiresAt);

    if (
        !quote.quoteId ||

        !Number.isFinite(expiresAt.getTime()) ||

        expiresAt.getTime() <= Date.now() + 30000
    ) {

        throw uberError(
            "Cotação de entrega indisponível"
        );
    }

    const pickupName =
        String(store.name || "").trim();

    const dropoffName =
        String(order.customer?.name || "").trim();

    if (!pickupName || !dropoffName) {

        throw uberError(
            "Dados do remetente ou destinatário incompletos",
            400
        );
    }

    const address =
        order.customer.address;

    const reference = [
        address.complement,
        address.reference
    ]
        .filter(Boolean)
        .join(" - ");

    return {

        quote_id:
            quote.quoteId,

        pickup_name:
            pickupName,

        pickup_business_name:
            pickupName,

        pickup_address:
            formatUberAddress(store.address),

        pickup_phone_number:
            formatPhoneNumber(
                process.env.UBER_PICKUP_PHONE
            ),

        pickup_notes:
            `Retirar pedido #${String(order._id).slice(-6).toUpperCase()}. Produtos congelados.`,

        dropoff_name:
            dropoffName,

        dropoff_address:
            formatUberAddress(address),

        dropoff_phone_number:
            formatPhoneNumber(
                order.customer.phone
            ),

        dropoff_notes:
            reference,

        manifest_reference:
            String(order._id),

        manifest_items: [
            {
                name: "Pedido Eskimó - produtos congelados",
                quantity: 1,
                size: packageSize
            }
        ],

        manifest_total_value:
            toCents(order.subtotal),

        external_id:
            externalReference,

        idempotency_key:
            idempotencyKey,

        deliverable_action:
            "deliverable_action_meet_at_door",

        undeliverable_action:
            "return",

        // SIMULAÇÃO DE ENTREGA

        test_specifications: {
            robo_courier_specification: {
                mode: "auto"
            }
        }
    };
}

// =====================================
// CONTRATAR ENTREGA
// =====================================

async function createUberDelivery(payload) {

    return uberRequest(

        "/deliveries",

        {
            method: "POST",

            body: payload
        }
    );
}

// =====================================
// CONSULTAR ENTREGA
// =====================================

async function getUberDelivery(deliveryId) {

    if (
        typeof deliveryId !== "string" ||

        !/^del_[a-zA-Z0-9_-]+$/.test(deliveryId)
    ) {

        throw uberError(
            "Identificador de entrega inválido",
            400
        );
    }

    const result =
        await uberRequest(
            `/deliveries/${encodeURIComponent(deliveryId)}`
        );

    if (result.id !== deliveryId) {

        throw uberError(
            "Identificador externo incompatível",
            502
        );
    }

    return result;
}

module.exports = {

    validateUberEnvironment,

    buildDeliveryPayload,

    createUberDelivery,

    getUberDelivery

};

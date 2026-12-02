
const Store = require("../../models/stores");

const {
    getUberAccessToken
} = require("./uberAuth");

const UBER_API_URL =
    "https://api.uber.com";

// =====================================
// FORMATAR ENDEREÇO
// =====================================

function formatUberAddress(address) {

    const requiredFields = [
        "street",
        "number",
        "city",
        "state",
        "zipCode"
    ];

    for (const field of requiredFields) {

        if (
            !String(address?.[field] ?? "").trim()
        ) {

            throw new Error(
                `Endereço incompleto: ${field}`
            );
        }
    }

    const streetLine =
        `${address.street}, ${address.number}`;

    const extraLine = [
        address.complement,
        address.neighborhood
    ]
        .filter(Boolean)
        .join(" - ");

    return JSON.stringify({

        street_address: [
            streetLine,
            extraLine
        ],

        city: address.city,

        state: address.state,

        zip_code: String(address.zipCode)
            .replace(/\D/g, ""),

        country: "BR"
    });
}

// =====================================
// CRIAR COTAÇÃO UBER
// =====================================

async function createUberQuote({

    storeId,

    dropoffAddress

}) {

    if (!storeId || !dropoffAddress) {

        throw new Error(
            "Loja e endereço de entrega são obrigatórios"
        );
    }

    const store =
        await Store.findById(storeId);

    if (!store || !store.active) {

        throw new Error(
            "Loja não encontrada ou inativa"
        );
    }

    const customerId =
        process.env.UBER_CUSTOMER_ID;

    if (!customerId) {

        throw new Error(
            "UBER_CUSTOMER_ID não configurado"
        );
    }

    const pickupAddress =
        formatUberAddress(store.address);

    const destinationAddress =
        formatUberAddress(dropoffAddress);

    const token =
        await getUberAccessToken();

    const response = await fetch(

        `${UBER_API_URL}/v1/customers/${encodeURIComponent(customerId)}/delivery_quotes`,

        {
            method: "POST",

            headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json"
            },

            body: JSON.stringify({

                pickup_address: pickupAddress,

                dropoff_address: destinationAddress
            }),

            signal: AbortSignal.timeout(15000)
        }
    );

    const data = await response.json();

    if (!response.ok) {

        const errorCode =
            data.code || data.error || "unknown";

        throw new Error(
            `Erro na cotação Uber (${response.status}): ${errorCode}`
        );
    }

    if (
        !data.id ||
        !Number.isSafeInteger(data.fee) ||
        data.fee < 0
    ) {

        throw new Error(
            "Resposta de cotação inválida da Uber"
        );
    }

    return {

        quoteId: data.id,

        feeInCents: data.fee,

        currency: (
            data.currency_type ||
            data.currency ||
            ""
        ).toUpperCase(),

        durationMinutes:
            data.duration,

        pickupDurationMinutes:
            data.pickup_duration,

        expiresAt:
            data.expires
    };
}

module.exports = {

    createUberQuote,

    formatUberAddress

};

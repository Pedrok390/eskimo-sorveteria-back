"use strict";

const {
    createHmac,
    randomUUID
} = require("node:crypto");

const {
    BASE_URL,
    MARKET,
    validateEnvironment,
    lalamoveError,
    toCents
} = require("./lalamovePolicy");

function validId(value) {

    return typeof value === "string" &&

        /^[A-Za-z0-9_-]{1,200}$/.test(value);
}

function validObjectId(value) {

    return /^[a-f0-9]{24}$/i.test(
        String(value || "")
    );
}

function ensure(condition, code, status = 400) {

    if (!condition) {

        throw lalamoveError(
            code,
            status
        );
    }
}

// =====================================
// VALIDAR CONTATOS
// =====================================

function normalizeContact(contact) {

    ensure(

        typeof contact?.name === "string" &&

        contact.name.trim().length > 0 &&

        contact.name.length <= 100 &&

        !/[\u0000-\u001f\u007f]/.test(
            contact.name
        ),

        "LALAMOVE_CONTACT_NAME_INVALID"
    );

    ensure(

        typeof contact.phone === "string",

        "LALAMOVE_PHONE_INVALID"
    );

    const digits = contact.phone.replace(
        /\D/g,
        ""
    );

    const phone =

        digits.length === 11

            ? "+55" + digits

            : "+" + digits;

    ensure(

        /^\+55[1-9][0-9]9[0-9]{8}$/.test(phone),

        "LALAMOVE_PHONE_INVALID"
    );

    return {

        name: contact.name.trim(),

        phone
    };
}

// =====================================
// PREPARAR CONTRATACAO
// =====================================

function prepareLalamoveOrder({

    reservation,

    quote,

    sender,

    recipient,

    now = Date.now()

}) {

    ensure(

        reservation?.provider === "lalamove" &&

        reservation.environment === "test" &&

        reservation.status === "dispatching" &&

        validObjectId(reservation._id) &&

        validObjectId(reservation.order) &&

        validObjectId(reservation.store),

        "LALAMOVE_RESERVATION_INVALID",

        409
    );

    ensure(

        quote?.provider === "lalamove" &&

        quote.environment === "test" &&

        quote.currency === "BRL" &&

        quote.dispatchAllowed === false &&

        quote.thermalBag === true &&

        ["LALAGO", "LALAPRO"].includes(
            quote.serviceType
        ),

        "LALAMOVE_ORDER_QUOTE_INVALID"
    );

    ensure(

        validId(quote.quoteId) &&

        reservation.quoteId === quote.quoteId,

        "LALAMOVE_ORDER_QUOTE_MISMATCH",

        409
    );

    ensure(

        Number.isSafeInteger(
            quote.feeInCents
        ) &&

        quote.feeInCents >= 0 &&

        reservation.quotedFeeInCents ===
            quote.feeInCents,

        "LALAMOVE_ORDER_FEE_MISMATCH",

        409
    );

    ensure(

        Number.isFinite(
            Date.parse(quote.expiresAt)
        ) &&

        Date.parse(quote.expiresAt) >
            now + 30000 &&

        new Date(reservation.quoteExpiresAt).getTime() ===
            Date.parse(quote.expiresAt),

        "LALAMOVE_ORDER_QUOTE_EXPIRED",

        409
    );

    ensure(

        Array.isArray(quote.stopIds) &&

        quote.stopIds.length === 2 &&

        quote.stopIds.every(validId) &&

        new Set(quote.stopIds).size === 2,

        "LALAMOVE_ORDER_STOPS_INVALID"
    );

    const origin = normalizeContact(sender);

    const destination =
        normalizeContact(recipient);

    return {

        data: {

            quotationId: quote.quoteId,

            sender: {

                stopId: quote.stopIds[0],

                ...origin
            },

            recipients: [

                {

                    stopId: quote.stopIds[1],

                    ...destination
                }
            ],

            isPODEnabled: false,

            metadata: {

                eskimoReference:
                    String(reservation._id)
            }
        }
    };
}

// =====================================
// NORMALIZAR RESPOSTA
// =====================================

function normalizeLalamoveOrder(data) {

    ensure(

        validId(data?.orderId) &&

        validId(data?.quotationId) &&

        typeof data?.status === "string" &&

        /^[A-Z][A-Z0-9_]{0,60}$/.test(
            data.status
        ) &&

        data.priceBreakdown?.currency === "BRL",

        "LALAMOVE_ORDER_RESPONSE_INVALID",

        502
    );

    const statusMap = {

        ASSIGNING_DRIVER: "pending",

        ON_GOING: "in_progress",

        PICKED_UP: "pickup_complete",

        COMPLETED: "delivered",

        CANCELED: "canceled",

        REJECTED: "rejected",

        EXPIRED: "expired"
    };

    const recognized = Object.hasOwn(

        statusMap,

        data.status
    );

    return {

        provider: "lalamove",

        environment: "test",

        providerOrderId: data.orderId,

        quoteId: data.quotationId,

        providerStatus: data.status,

        status:

            recognized

                ? statusMap[data.status]

                : "needs_review",

        feeInCents: toCents(
            data.priceBreakdown.total
        ),

        currency: "BRL",

        reviewRequired: !recognized
    };
}

// =====================================
// TRANSPORTE RESTRITO
// =====================================

function createLalamoveOrderTransport({

    env = process.env,

    fetchImpl,

    now = Date.now

} = {}) {

    validateEnvironment(env);

    ensure(

        typeof fetchImpl === "function",

        "LALAMOVE_TRANSPORT_NOT_CONFIGURED",

        503
    );

    function guard() {

        const credentials =
            validateEnvironment(env);

        ensure(

            env.NODE_ENV === "development" &&

            env.LALAMOVE_SANDBOX_DISPATCH_ENABLED ===
                "true",

            "LALAMOVE_SANDBOX_DISPATCH_BLOCKED",

            503
        );

        return credentials;
    }

    async function request(
        method,
        endpoint,
        payload
    ) {

        const credentials = guard();

        const allowed =

            (
                method === "POST" &&

                endpoint === "/v3/orders"
            ) ||

            (
                ["GET", "DELETE"].includes(method) &&

                /^\/v3\/orders\/[A-Za-z0-9_-]{1,200}$/
                    .test(endpoint)
            );

        ensure(

            allowed,

            "LALAMOVE_OPERATION_BLOCKED",

            403
        );

        const body = payload

            ? JSON.stringify(payload)

            : "";

        const timestamp = String(now());

        const canonical = [

            timestamp,

            method,

            endpoint,

            "",

            body

        ].join(
            String.fromCharCode(13, 10)
        );

        const signature = createHmac(

            "sha256",

            credentials.apiSecret

        )
            .update(canonical, "utf8")
            .digest("hex");

        const requestId = randomUUID();

        let response;

        try {

            response = await fetchImpl(

                BASE_URL + endpoint,

                {

                    method,

                    headers: {

                        Authorization:

                            "hmac " +

                            credentials.apiKey +

                            ":" + timestamp +

                            ":" + signature,

                        Market: MARKET,

                        "Request-ID": requestId,

                        "Content-Type":
                            "application/json",

                        Accept:
                            "application/json"
                    },

                    ...(payload ? { body } : {}),

                    redirect: "error",

                    signal:
                        AbortSignal.timeout(20000)
                }
            );

        } catch {

            throw Object.assign(

                lalamoveError(

                    method === "POST"

                        ? "LALAMOVE_REGISTRATION_UNCERTAIN"

                        : "LALAMOVE_COMMUNICATION_FAILED",

                    502
                ),

                { requestId }
            );
        }

        const expectedStatus =

            method === "POST"

                ? 201

                : method === "DELETE"

                    ? 204

                    : 200;

        if (response.status !== expectedStatus) {

            throw Object.assign(

                lalamoveError(

                    "LALAMOVE_REQUEST_FAILED",

                    502,

                    response.status
                ),

                { requestId }
            );
        }

        if (method === "DELETE") {

            return null;
        }

        try {

            const result =
                await response.json();

            return result.data;

        } catch {

            throw Object.assign(

                lalamoveError(

                    method === "POST"

                        ? "LALAMOVE_REGISTRATION_UNCERTAIN"

                        : "LALAMOVE_RESPONSE_INVALID",

                    502
                ),

                { requestId }
            );
        }
    }

    // =====================================
    // REGISTRAR
    // =====================================

    async function register(input) {

        guard();

        const payload = prepareLalamoveOrder({

            ...input,

            now: now()
        });

        const raw = await request(

            "POST",

            "/v3/orders",

            payload
        );

        try {

            const result =
                normalizeLalamoveOrder(raw);

            ensure(

                result.quoteId ===
                    input.quote.quoteId &&

                result.feeInCents ===
                    input.quote.feeInCents,

                "LALAMOVE_REGISTERED_ORDER_MISMATCH",

                409
            );

            return result;

        } catch (error) {

            // Preservar identificador para reconciliacao.
            // Nunca reenviar automaticamente o POST.

            error.providerOrderId =

                validId(raw?.orderId)

                    ? raw.orderId

                    : null;

            error.reviewRequired = true;

            throw error;
        }
    }

    // =====================================
    // CONSULTAR
    // =====================================

    async function getOrder({
        providerOrderId,
        quoteId
    }) {

        ensure(

            validId(providerOrderId) &&

            validId(quoteId),

            "LALAMOVE_ORDER_IDENTIFIER_INVALID"
        );

        const raw = await request(

            "GET",

            "/v3/orders/" + providerOrderId
        );

        const result =
            normalizeLalamoveOrder(raw);

        ensure(

            result.providerOrderId ===
                providerOrderId &&

            result.quoteId === quoteId,

            "LALAMOVE_ORDER_IDENTITY_MISMATCH",

            409
        );

        return result;
    }

    // =====================================
    // CANCELAR ANTES DA ATRIBUICAO
    // =====================================

    async function cancelOrder(input) {

        const current =
            await getOrder(input);

        if (

            current.providerStatus ===
                "CANCELED"

        ) {

            return {

                ...current,

                cancellationConfirmed: true
            };
        }

        ensure(

            current.providerStatus ===
                "ASSIGNING_DRIVER",

            "LALAMOVE_CANCELLATION_REQUIRES_REVIEW",

            409
        );

        await request(

            "DELETE",

            "/v3/orders/" +
                current.providerOrderId
        );

        const after =
            await getOrder(input);

        return {

            ...after,

            cancellationConfirmed:

                after.providerStatus === "CANCELED",

            reviewRequired:

                after.reviewRequired ||

                after.providerStatus !== "CANCELED"
        };
    }

    return Object.freeze({

        register,

        getOrder,

        cancelOrder
    });
}

module.exports = {

    prepareLalamoveOrder,

    normalizeLalamoveOrder,

    createLalamoveOrderTransport
};

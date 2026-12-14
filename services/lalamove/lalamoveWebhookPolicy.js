"use strict";

const {

    createHmac,

    createHash,

    timingSafeEqual

} = require("node:crypto");

const {

    validateEnvironment,

    lalamoveError

} = require("./lalamovePolicy");

const WEBHOOK_PATH =
    "/webhooks/lalamove";

const MAX_AGE_MS =
    24 * 60 * 60 * 1000 + 300000;

const MAX_FUTURE_MS =
    300000;

const MAX_DATA_BYTES =
    65536;

function ensure(condition, code, status = 400) {

    if (!condition) {

        throw lalamoveError(code, status);
    }
}

function isObject(value) {

    return Boolean(

        value &&

        typeof value === "object" &&

        !Array.isArray(value)
    );
}

function validId(value) {

    return (

        typeof value === "string" &&

        /^[A-Za-z0-9_-]{1,200}$/.test(value)
    );
}

function safeEqual(first, second) {

    if (

        typeof first !== "string" ||

        typeof second !== "string"

    ) {

        return false;
    }

    const left = Buffer.from(first, "utf8");

    const right = Buffer.from(second, "utf8");

    return (

        left.length === right.length &&

        timingSafeEqual(left, right)
    );
}

// =====================================
// VALIDAR ASSINATURA OFICIAL
// =====================================

function verifyLalamoveWebhook({

    payload,

    env = process.env,

    now = Date.now()

}) {

    const credentials =
        validateEnvironment(env);

    ensure(

        env.NODE_ENV === "development" &&

        env.LALAMOVE_WEBHOOK_ENABLED === "true",

        "LALAMOVE_WEBHOOK_DISABLED",

        503
    );

    ensure(

        isObject(payload) &&

        isObject(payload.data),

        "LALAMOVE_WEBHOOK_PAYLOAD_INVALID"
    );

    ensure(

        safeEqual(

            payload.apiKey,

            credentials.apiKey
        ),

        "LALAMOVE_WEBHOOK_AUTH_INVALID",

        401
    );

    ensure(

        Number.isSafeInteger(payload.timestamp) &&

        payload.timestamp > 0,

        "LALAMOVE_WEBHOOK_TIMESTAMP_INVALID"
    );

    // O timestamp dos webhooks utiliza segundos.
    // Nao confundir com as requisicoes de API.

    const timestampMs =
        payload.timestamp * 1000;

    ensure(

        Number.isSafeInteger(timestampMs) &&

        timestampMs <= now + MAX_FUTURE_MS &&

        timestampMs >= now - MAX_AGE_MS,

        "LALAMOVE_WEBHOOK_TIMESTAMP_INVALID"
    );

    ensure(

        typeof payload.signature === "string" &&

        /^[a-f0-9]{64}$/.test(payload.signature),

        "LALAMOVE_WEBHOOK_AUTH_INVALID",

        401
    );

    let body;

    try {

        body = JSON.stringify(payload.data);

    } catch {

        throw lalamoveError(

            "LALAMOVE_WEBHOOK_PAYLOAD_INVALID",

            400
        );
    }

    ensure(

        Buffer.byteLength(body, "utf8") <=
            MAX_DATA_BYTES,

        "LALAMOVE_WEBHOOK_PAYLOAD_TOO_LARGE",

        413
    );

    const canonical = [

        String(payload.timestamp),

        "POST",

        WEBHOOK_PATH,

        "",

        body

    ].join(
        String.fromCharCode(13, 10)
    );

    const expected = createHmac(

        "sha256",

        credentials.apiSecret

    )
        .update(canonical, "utf8")
        .digest("hex");

    ensure(

        safeEqual(payload.signature, expected),

        "LALAMOVE_WEBHOOK_AUTH_INVALID",

        401
    );

    // A assinatura oficial protege data e timestamp.
    //
    // eventId e eventType nao fazem parte do HMAC.
    // Nao utiliza-los para alterar pedidos
    // nem como unica chave de deduplicacao.

    const providerOrderId =
        payload.data.order?.orderId;

    const market =
        payload.data.order?.market;

    if (!validId(providerOrderId)) {

        return {

            actionable: false
        };
    }

    if (market != null) {

        ensure(

            typeof market === "string" &&

            market.replace(/[\s_]/g, "")
                .toUpperCase() === "BRRIO",

            "LALAMOVE_WEBHOOK_MARKET_INVALID"
        );
    }

    const contentHash = createHash("sha256")

        .update(body, "utf8")

        .digest("hex");

    return {

        actionable: true,

        providerOrderId,

        contentHash,

        receivedAt: new Date(now)
    };
}

module.exports = {

    WEBHOOK_PATH,

    MAX_AGE_MS,

    verifyLalamoveWebhook
};

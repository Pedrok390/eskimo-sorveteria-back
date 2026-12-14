"use strict";

const test = require("node:test");

const assert =
    require("node:assert/strict");

const {
    createHmac
} = require("node:crypto");

const {

    prepareLalamoveOrder,

    normalizeLalamoveOrder,

    createLalamoveOrderTransport

} = require(

    "../services/lalamove/lalamoveOrderTransport"
);

const NOW = 1800000000000;

const ORDER_ID =
    "3650237677443994376";

function fixture() {

    const expiresAt =
        new Date(NOW + 300000)
            .toISOString();

    const env = {

        NODE_ENV: "development",

        LALAMOVE_ENV: "sandbox",

        LALAMOVE_DELIVERY_ENABLED: "false",

        LALAMOVE_SANDBOX_DISPATCH_ENABLED: "true",

        LALAMOVE_API_KEY:
            "pk_test_synthetic",

        LALAMOVE_API_SECRET:
            "sk_test_synthetic"
    };

    const quote = {

        provider: "lalamove",

        environment: "test",

        quoteId: "123456789",

        currency: "BRL",

        feeInCents: 838,

        serviceType: "LALAGO",

        thermalBag: true,

        dispatchAllowed: false,

        stopIds: ["1001", "1002"],

        expiresAt
    };

    const reservation = {

        _id: "111111111111111111111111",

        order: "222222222222222222222222",

        store: "333333333333333333333333",

        provider: "lalamove",

        environment: "test",

        status: "dispatching",

        quoteId: quote.quoteId,

        quotedFeeInCents: 838,

        quoteExpiresAt:
            new Date(expiresAt)
    };

    const input = {

        quote,

        reservation,

        sender: {

            name: "Synthetic sender",

            phone: "21999999999"
        },

        recipient: {

            name: "Synthetic recipient",

            phone: "21999999999"
        }
    };

    const raw = {

        orderId: ORDER_ID,

        quotationId: quote.quoteId,

        status: "ASSIGNING_DRIVER",

        priceBreakdown: {

            total: "8.38",

            currency: "BRL"
        }
    };

    const identity = {

        providerOrderId: ORDER_ID,

        quoteId: quote.quoteId
    };

    return {

        env,

        input,

        raw,

        identity
    };
}

function response(status, data) {

    return {

        status,

        async json() {

            return { data };
        }
    };
}

// =====================================
// VALIDACAO DE PAYLOAD
// =====================================

test(
    "Payload utiliza cotacao e paradas corretas",
    () => {

        const f = fixture();

        const result =
            prepareLalamoveOrder({

                ...f.input,

                now: NOW
            });

        assert.equal(
            result.data.quotationId,
            "123456789"
        );

        assert.equal(
            result.data.sender.stopId,
            "1001"
        );

        assert.equal(
            result.data.recipients[0].stopId,
            "1002"
        );

        assert.equal(
            result.data.sender.phone,
            "+5521999999999"
        );

        assert.equal(
            result.data.isPODEnabled,
            false
        );
    }
);

test(
    "Contratacao sem reserva bloqueada",
    () => {

        const f = fixture();

        f.input.reservation = null;

        assert.throws(

            () => prepareLalamoveOrder({

                ...f.input,

                now: NOW
            }),

            {
                code:
                    "LALAMOVE_RESERVATION_INVALID"
            }
        );
    }
);

test(
    "Reserva de outro prestador bloqueada",
    () => {

        const f = fixture();

        f.input.reservation.provider =
            "uber_direct";

        assert.throws(

            () => prepareLalamoveOrder({

                ...f.input,

                now: NOW
            }),

            {
                code:
                    "LALAMOVE_RESERVATION_INVALID"
            }
        );
    }
);

test(
    "Frete divergente bloqueado",
    () => {

        const f = fixture();

        f.input.reservation
            .quotedFeeInCents = 100;

        assert.throws(

            () => prepareLalamoveOrder({

                ...f.input,

                now: NOW
            }),

            {
                code:
                    "LALAMOVE_ORDER_FEE_MISMATCH"
            }
        );
    }
);

test(
    "Cotacao divergente bloqueada",
    () => {

        const f = fixture();

        f.input.reservation.quoteId =
            "different";

        assert.throws(

            () => prepareLalamoveOrder({

                ...f.input,

                now: NOW
            }),

            {
                code:
                    "LALAMOVE_ORDER_QUOTE_MISMATCH"
            }
        );
    }
);

test(
    "Cotacao proxima da expiracao bloqueada",
    () => {

        const f = fixture();

        f.input.quote.expiresAt =

            new Date(NOW + 10000)
                .toISOString();

        assert.throws(

            () => prepareLalamoveOrder({

                ...f.input,

                now: NOW
            }),

            {
                code:
                    "LALAMOVE_ORDER_QUOTE_EXPIRED"
            }
        );
    }
);

test(
    "Bolsa termica obrigatoria",
    () => {

        const f = fixture();

        f.input.quote.thermalBag = false;

        assert.throws(

            () => prepareLalamoveOrder({

                ...f.input,

                now: NOW
            })
        );
    }
);

test(
    "Telefone invalido bloqueado",
    () => {

        const f = fixture();

        f.input.recipient.phone =
            "123";

        assert.throws(

            () => prepareLalamoveOrder({

                ...f.input,

                now: NOW
            }),

            {
                code:
                    "LALAMOVE_PHONE_INVALID"
            }
        );
    }
);

// =====================================
// TRANSPORTE
// =====================================

test(
    "Contratacao bloqueada por padrao",
    async () => {

        const f = fixture();

        delete f.env
            .LALAMOVE_SANDBOX_DISPATCH_ENABLED;

        let calls = 0;

        const transport =
            createLalamoveOrderTransport({

                env: f.env,

                now: () => NOW,

                async fetchImpl() {

                    calls++;
                }
            });

        await assert.rejects(

            transport.register(f.input),

            {
                code:
                    "LALAMOVE_SANDBOX_DISPATCH_BLOCKED"
            }
        );

        assert.equal(calls, 0);
    }
);

test(
    "Transporte explicito obrigatorio",
    () => {

        const f = fixture();

        assert.throws(

            () => createLalamoveOrderTransport({

                env: f.env
            }),

            {
                code:
                    "LALAMOVE_TRANSPORT_NOT_CONFIGURED"
            }
        );
    }
);

test(
    "Ambiente comercial nao envia requisicao",
    async () => {

        const f = fixture();

        f.env.NODE_ENV =
            "production";

        let calls = 0;

        const transport =
            createLalamoveOrderTransport({

                env: f.env,

                now: () => NOW,

                async fetchImpl() {

                    calls++;
                }
            });

        await assert.rejects(

            transport.register(f.input),

            {
                code:
                    "LALAMOVE_SANDBOX_DISPATCH_BLOCKED"
            }
        );

        assert.equal(calls, 0);
    }
);

test(
    "Registro Sandbox assinado corretamente",
    async () => {

        const f = fixture();

        let calls = 0;

        const transport =
            createLalamoveOrderTransport({

                env: f.env,

                now: () => NOW,

                async fetchImpl(url, options) {

                    calls++;

                    assert.equal(

                        url,

                        "https://rest.sandbox.lalamove.com/v3/orders"
                    );

                    assert.equal(
                        options.method,
                        "POST"
                    );

                    const canonical = [

                        String(NOW),

                        "POST",

                        "/v3/orders",

                        "",

                        options.body

                    ].join(
                        String.fromCharCode(13, 10)
                    );

                    const expected = createHmac(

                        "sha256",

                        f.env.LALAMOVE_API_SECRET

                    )
                        .update(canonical)
                        .digest("hex");

                    assert.equal(

                        options.headers.Authorization,

                        "hmac " +

                        f.env.LALAMOVE_API_KEY +

                        ":" + NOW +

                        ":" + expected
                    );

                    return response(

                        201,

                        f.raw
                    );
                }
            });

        const result =
            await transport.register(f.input);

        assert.equal(calls, 1);

        assert.equal(
            result.providerOrderId,
            ORDER_ID
        );

        assert.equal(
            result.status,
            "pending"
        );

        assert.equal(
            result.feeInCents,
            838
        );
    }
);

test(
    "Falha de registro nao provoca novo POST",
    async () => {

        const f = fixture();

        let calls = 0;

        const transport =
            createLalamoveOrderTransport({

                env: f.env,

                now: () => NOW,

                async fetchImpl() {

                    calls++;

                    throw new Error(
                        "Timeout"
                    );
                }
            });

        await assert.rejects(

            transport.register(f.input),

            {
                code:
                    "LALAMOVE_REGISTRATION_UNCERTAIN"
            }
        );

        assert.equal(calls, 1);
    }
);

test(
    "Frete externo divergente preserva identificador",
    async () => {

        const f = fixture();

        f.raw.priceBreakdown.total =
            "10.00";

        const transport =
            createLalamoveOrderTransport({

                env: f.env,

                now: () => NOW,

                async fetchImpl() {

                    return response(
                        201,
                        f.raw
                    );
                }
            });

        await assert.rejects(

            transport.register(f.input),

            {

                code:
                    "LALAMOVE_REGISTERED_ORDER_MISMATCH",

                providerOrderId:
                    ORDER_ID,

                reviewRequired: true
            }
        );
    }
);

test(
    "Identificador longo preservado como string",
    () => {

        const f = fixture();

        const result =
            normalizeLalamoveOrder(f.raw);

        assert.equal(
            result.providerOrderId,
            ORDER_ID
        );

        assert.equal(
            typeof result.providerOrderId,
            "string"
        );
    }
);

test(
    "Status desconhecido exige revisao",
    () => {

        const f = fixture();

        f.raw.status =
            "UNKNOWN_STATUS";

        const result =
            normalizeLalamoveOrder(f.raw);

        assert.equal(
            result.status,
            "needs_review"
        );

        assert.equal(
            result.reviewRequired,
            true
        );
    }
);

test(
    "Consulta de identidade divergente bloqueada",
    async () => {

        const f = fixture();

        f.raw.quotationId =
            "different";

        const transport =
            createLalamoveOrderTransport({

                env: f.env,

                async fetchImpl() {

                    return response(
                        200,
                        f.raw
                    );
                }
            });

        await assert.rejects(

            transport.getOrder(f.identity),

            {
                code:
                    "LALAMOVE_ORDER_IDENTITY_MISMATCH"
            }
        );
    }
);

// =====================================
// CANCELAMENTO
// =====================================

test(
    "Cancelamento confirmado mediante consulta",
    async () => {

        const f = fixture();

        const methods = [];

        const transport =
            createLalamoveOrderTransport({

                env: f.env,

                async fetchImpl(url, options) {

                    methods.push(
                        options.method
                    );

                    if (
                        options.method === "DELETE"
                    ) {

                        return response(204);
                    }

                    return response(

                        200,

                        {

                            ...f.raw,

                            status:

                                methods.length === 1

                                    ? "ASSIGNING_DRIVER"

                                    : "CANCELED"
                        }
                    );
                }
            });

        const result =
            await transport.cancelOrder(
                f.identity
            );

        assert.deepEqual(

            methods,

            ["GET", "DELETE", "GET"]
        );

        assert.equal(

            result.cancellationConfirmed,

            true
        );
    }
);

test(
    "HTTP 204 sozinho nao confirma cancelamento",
    async () => {

        const f = fixture();

        const transport =
            createLalamoveOrderTransport({

                env: f.env,

                async fetchImpl(url, options) {

                    return options.method === "DELETE"

                        ? response(204)

                        : response(200, f.raw);
                }
            });

        const result =
            await transport.cancelOrder(
                f.identity
            );

        assert.equal(

            result.cancellationConfirmed,

            false
        );

        assert.equal(

            result.reviewRequired,

            true
        );
    }
);

test(
    "Pedido cancelado nao recebe novo DELETE",
    async () => {

        const f = fixture();

        f.raw.status =
            "CANCELED";

        const methods = [];

        const transport =
            createLalamoveOrderTransport({

                env: f.env,

                async fetchImpl(url, options) {

                    methods.push(
                        options.method
                    );

                    return response(
                        200,
                        f.raw
                    );
                }
            });

        const result =
            await transport.cancelOrder(
                f.identity
            );

        assert.deepEqual(
            methods,
            ["GET"]
        );

        assert.equal(
            result.cancellationConfirmed,
            true
        );
    }
);

test(
    "Entrega em andamento exige revisao para cancelar",
    async () => {

        const f = fixture();

        f.raw.status =
            "ON_GOING";

        const methods = [];

        const transport =
            createLalamoveOrderTransport({

                env: f.env,

                async fetchImpl(url, options) {

                    methods.push(
                        options.method
                    );

                    return response(
                        200,
                        f.raw
                    );
                }
            });

        await assert.rejects(

            transport.cancelOrder(f.identity),

            {
                code:
                    "LALAMOVE_CANCELLATION_REQUIRES_REVIEW"
            }
        );

        assert.deepEqual(
            methods,
            ["GET"]
        );
    }
);



test(
    "Cotacao preserva milissegundos da reserva MongoDB",
    () => {

        const f = fixture();

        const expiresAt = new Date(

            NOW + 300123

        ).toISOString();

        f.input.quote.expiresAt =
            expiresAt;

        f.input.reservation.quoteExpiresAt =
            new Date(expiresAt);

        assert.equal(

            f.input.reservation.quoteExpiresAt
                .getMilliseconds(),

            123
        );

        const result =
            prepareLalamoveOrder({

                ...f.input,

                now: NOW
            });

        assert.equal(

            result.data.quotationId,

            f.input.quote.quoteId
        );
    }
);

test(
    "Diferenca real de um milissegundo permanece bloqueada",
    () => {

        const f = fixture();

        f.input.quote.expiresAt =

            new Date(NOW + 300123)
                .toISOString();

        f.input.reservation.quoteExpiresAt =

            new Date(NOW + 300124);

        assert.throws(

            () => prepareLalamoveOrder({

                ...f.input,

                now: NOW
            }),

            {

                code:
                    "LALAMOVE_ORDER_QUOTE_EXPIRED"
            }
        );
    }
);

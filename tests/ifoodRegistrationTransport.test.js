"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {

    normalizeTrackingUrl,

    normalizeRegistrationResponse,

    createRegistrationTransport

} = require("../services/ifood/ifoodRegistrationTransport");

const {

    TEST_MERCHANTS

} = require("../services/ifood/ifoodPolicy");

const providerOrderId =
    "522e4d7e-0ce1-44f3-8cc7-73a9f190a5e8";

const trackingUrl =
    "https://meupedido.ifood.com.br/" +
        providerOrderId;

function fixture() {

    return {

        provider: "ifood",

        environment: "test",

        merchantId: TEST_MERCHANTS[0],

        method: "POST",

        dispatchAllowed: false,

        body: {

            customer: {
                name: "Cliente Teste"
            }
        }
    };
}

test("URL oficial de rastreamento aceita", () => {

    assert.equal(

        normalizeTrackingUrl(trackingUrl),

        trackingUrl
    );
});

for (const url of [

    null,

    "http://meupedido.ifood.com.br/test",

    "https://example.com/test",

    "https://meupedido.ifood.com.br.example.com",

    "https://user:password@meupedido.ifood.com.br"

]) {

    test("URL insegura descartada", () => {

        assert.equal(
            normalizeTrackingUrl(url),
            null
        );
    });
}

test("Resposta de registro normalizada", () => {

    assert.deepEqual(

        normalizeRegistrationResponse({

            id: providerOrderId,

            trackingUrl
        }),

        {

            providerOrderId,

            trackingUrl
        }
    );
});

test("Resposta sem identificador rejeitada", () => {

    assert.throws(

        () => normalizeRegistrationResponse({})
    );
});

test("HTTP 202 registra solicitacao aceita", async () => {

    let calls = 0;

    const register = createRegistrationTransport({

        getAccessToken:
            async () => "fixture-token",

        fetchImpl:
            async (url, options) => {

                calls++;

                assert.equal(

                    url,

                    "https://merchant-api.ifood.com.br" +

                        "/shipping/v1.0/merchants/" +

                        TEST_MERCHANTS[0] +

                        "/orders"
                );

                assert.equal(options.method, "POST");

                assert.equal(

                    options.headers.Authorization,

                    "Bearer fixture-token"
                );

                assert.equal(

                    Object.hasOwn(
                        JSON.parse(options.body),
                        "payments"
                    ),

                    false
                );

                return {

                    status: 202,

                    async json() {

                        return {

                            id: providerOrderId,

                            trackingUrl
                        };
                    }
                };
            }
    });

    const result = await register(fixture());

    assert.equal(

        result.providerOrderId,

        providerOrderId
    );

    assert.equal(calls, 1);
});

for (const status of [400, 401, 403, 429, 500, 503]) {

    test("HTTP " + status + " nao reenvia POST", async () => {

        let calls = 0;

        const register =
            createRegistrationTransport({

                getAccessToken:
                    async () => "fixture-token",

                fetchImpl: async () => {

                    calls++;

                    return { status };
                }
            });

        await assert.rejects(

            register(fixture()),

            error =>
                error.providerStatus === status
        );

        assert.equal(calls, 1);
    });
}

test("Falha de rede nao dispara segundo envio", async () => {

    let calls = 0;

    const register = createRegistrationTransport({

        getAccessToken:
            async () => "fixture-token",

        fetchImpl: async () => {

            calls++;

            throw new Error("Timeout simulado");
        }
    });

    await assert.rejects(

        register(fixture()),

        error =>

            error.code ===
                "IFOOD_REGISTRATION_UNCERTAIN"
    );

    assert.equal(calls, 1);
});

test("Pagamento na entrega bloqueado", async () => {

    const input = fixture();

    input.body.payments = {};

    let calls = 0;

    const register = createRegistrationTransport({

        getAccessToken:
            async () => "fixture-token",

        fetchImpl: async () => {

            calls++;

            throw new Error("Nao permitido");
        }
    });

    await assert.rejects(
        register(input)
    );

    assert.equal(calls, 0);
});

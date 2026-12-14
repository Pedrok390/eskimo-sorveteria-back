"use strict";

const test = require("node:test");

const assert =
    require("node:assert/strict");

const {
    createHmac
} = require("node:crypto");

const {
    createLalamoveClient
} = require(
    "../services/lalamove/lalamoveClient"
);

const {
    prepareQuote,
    normalizeQuote,
    toCents
} = require(
    "../services/lalamove/lalamovePolicy"
);

const NOW = 1800000000000;

function fixture() {

    const env = {

        LALAMOVE_ENV: "sandbox",

        LALAMOVE_DELIVERY_ENABLED: "false",

        LALAMOVE_API_KEY:
            "pk_test_synthetic",

        LALAMOVE_API_SECRET:
            "sk_test_synthetic"
    };

    const input = {

        stops: [

            {

                address: "Synthetic origin",

                coordinates: {

                    lat: "-22.90",

                    lng: "-43.55"
                }
            },

            {

                address: "Synthetic destination",

                coordinates: {

                    lat: "-22.91",

                    lng: "-43.56"
                }
            }
        ]
    };

    const requested =
        prepareQuote(input).data;

    const response = {

        quotationId: "123456789",

        serviceType: "LALAGO",

        specialRequests: [
            "THERMAL_BAG_1"
        ],

        expiresAt:
            new Date(NOW + 300000)
                .toISOString(),

        priceBreakdown: {

            total: "8.38",

            currency: "BRL"
        },

        distance: {

            value: "4900",

            unit: "m"
        },

        stops: [

            {
                stopId: "1001",

                coordinates: {

                    lat: "-22.90",

                    lng: "-43.55"
                }
            },

            {
                stopId: "1002",

                coordinates: {

                    lat: "-22.91",

                    lng: "-43.56"
                }
            }
        ]
    };

    return {
        env,
        input,
        requested,
        response
    };
}

test(
    "LalaGo utiliza bolsa termica por padrao",
    () => {

        const f = fixture();

        assert.equal(
            f.requested.serviceType,
            "LALAGO"
        );

        assert.deepEqual(
            f.requested.specialRequests,
            ["THERMAL_BAG_1"]
        );
    }
);

test(
    "LalaPro pode ser utilizado",
    () => {

        const f = fixture();

        assert.equal(

            prepareQuote({

                ...f.input,

                serviceType: "LALAPRO"

            }).data.serviceType,

            "LALAPRO"
        );
    }
);

test(
    "Modalidade por hora bloqueada",
    () => {

        const f = fixture();

        assert.throws(
            () => prepareQuote({

                ...f.input,

                serviceType: "LALAGOFOUR"
            })
        );
    }
);

test(
    "Credenciais de producao bloqueadas",
    () => {

        const f = fixture();

        f.env.LALAMOVE_API_KEY =
            "pk_prod_synthetic";

        assert.throws(
            () => createLalamoveClient(f)
        );
    }
);

test(
    "Ambiente de producao bloqueado",
    () => {

        const f = fixture();

        f.env.LALAMOVE_ENV =
            "production";

        assert.throws(
            () => createLalamoveClient(f)
        );
    }
);

test(
    "Ativacao comercial bloqueada",
    () => {

        const f = fixture();

        f.env.LALAMOVE_DELIVERY_ENABLED =
            "true";

        assert.throws(
            () => createLalamoveClient(f)
        );
    }
);

test(
    "Frete normalizado corretamente",
    () => {

        const f = fixture();

        const quote = normalizeQuote(

            f.response,

            f.requested,

            NOW
        );

        assert.equal(quote.feeInCents, 838);

        assert.equal(
            quote.distanceMeters,
            4900
        );

        assert.equal(
            quote.thermalBag,
            true
        );

        assert.equal(
            quote.dispatchAllowed,
            false
        );

        assert.equal(
            quote.durationMinutes,
            null
        );
    }
);

for (const value of [
    -1,
    "8.381",
    "NaN",
    null,
    "",
    Infinity
]) {

    test(
        "Valor monetario invalido: " +
            String(value),

        () => assert.throws(
            () => toCents(value)
        )
    );
}

test(
    "Moeda diferente de BRL bloqueada",
    () => {

        const f = fixture();

        f.response.priceBreakdown.currency =
            "USD";

        assert.throws(
            () => normalizeQuote(
                f.response,
                f.requested,
                NOW
            )
        );
    }
);

test(
    "Cotacao expirada bloqueada",
    () => {

        const f = fixture();

        f.response.expiresAt =
            new Date(NOW - 1)
                .toISOString();

        assert.throws(
            () => normalizeQuote(
                f.response,
                f.requested,
                NOW
            )
        );
    }
);

test(
    "Ausencia da bolsa termica bloqueada",
    () => {

        const f = fixture();

        f.response.specialRequests = [];

        assert.throws(
            () => normalizeQuote(
                f.response,
                f.requested,
                NOW
            )
        );
    }
);

test(
    "Coordenadas invalidas bloqueadas",
    () => {

        const f = fixture();

        f.input.stops[0].coordinates.lat =
            "999";

        assert.throws(
            () => prepareQuote(f.input)
        );
    }
);

test(
    "Distancia invalida bloqueada",
    () => {

        const f = fixture();

        f.response.distance.value = "-1";

        assert.throws(
            () => normalizeQuote(
                f.response,
                f.requested,
                NOW
            )
        );
    }
);

test(
    "Paradas duplicadas bloqueadas",
    () => {

        const f = fixture();

        f.response.stops[1].stopId =
            "1001";

        assert.throws(
            () => normalizeQuote(
                f.response,
                f.requested,
                NOW
            )
        );
    }
);

test(
    "Assinatura HMAC e endpoint Sandbox",
    async () => {

        const f = fixture();

        let requests = 0;

        const client =
            createLalamoveClient({

                env: f.env,

                now: () => NOW,

                async fetchImpl(
                    url,
                    options
                ) {

                    requests++;

                    assert.equal(

                        url,

                        "https://rest.sandbox.lalamove.com/v3/quotations"
                    );

                    assert.equal(
                        options.method,
                        "POST"
                    );

                    const expected =
                        createHmac(

                            "sha256",

                            f.env.LALAMOVE_API_SECRET

                        )
                            .update([

                                String(NOW),

                                "POST",

                                "/v3/quotations",

                                "",

                                options.body

                            ].join("\r\n"))
                            .digest("hex");

                    assert.equal(

                        options.headers.Authorization,

                        "hmac " +
                            f.env.LALAMOVE_API_KEY +
                            ":" + NOW +
                            ":" + expected
                    );

                    assert.equal(
                        options.headers.Market,
                        "BR"
                    );

                    return {

                        ok: true,

                        status: 201,

                        async json() {

                            return {
                                data: f.response
                            };
                        }
                    };
                }
            });

        const quote =
            await client.createQuote(
                f.input
            );

        assert.equal(requests, 1);

        assert.equal(
            quote.feeInCents,
            838
        );

        assert.equal(
            client.createOrder,
            undefined
        );

        assert.equal(
            client.cancelOrder,
            undefined
        );
    }
);

test(
    "Cobertura Rio identificada",
    async () => {

        const f = fixture();

        const client =
            createLalamoveClient({

                env: f.env,

                async fetchImpl(url, options) {

                    assert.equal(
                        options.method,
                        "GET"
                    );

                    assert.ok(
                        url.endsWith("/v3/cities")
                    );

                    return {

                        ok: true,

                        async json() {

                            return {

                                data: [

                                    {

                                        locode: "BR RIO",

                                        services: [

                                            {
                                                key: "LALAGO"
                                            }
                                        ]
                                    }
                                ]
                            };
                        }
                    };
                }
            });

        const services =
            await client.getRioServices();

        assert.equal(
            services[0].key,
            "LALAGO"
        );
    }
);

test(
    "HTTP 422 tratado sem nova tentativa",
    async () => {

        const f = fixture();

        let calls = 0;

        const client =
            createLalamoveClient({

                env: f.env,

                async fetchImpl() {

                    calls++;

                    return {

                        ok: false,

                        status: 422
                    };
                }
            });

        await assert.rejects(

            client.createQuote(f.input),

            {
                code: "LALAMOVE_REQUEST_FAILED",
                providerStatus: 422
            }
        );

        assert.equal(calls, 1);
    }
);

test(
    "Falha de comunicacao nao provoca reenvio",
    async () => {

        const f = fixture();

        let calls = 0;

        const client =
            createLalamoveClient({

                env: f.env,

                async fetchImpl() {

                    calls++;

                    throw new Error(
                        "Network failure"
                    );
                }
            });

        await assert.rejects(

            client.createQuote(f.input),

            {
                code:
                    "LALAMOVE_COMMUNICATION_FAILED"
            }
        );

        assert.equal(calls, 1);
    }
);



test(
    "Regressao: endereco convencional aceito",
    () => {

        const f = fixture();

        assert.equal(
            f.requested.stops[0].address,
            "Synthetic origin"
        );
    }
);

test(
    "Regressao: endereco com caracteres de controle bloqueado",
    () => {

        const f = fixture();

        for (const character of [0, 10, 13, 31, 127]) {

            f.input.stops[0].address =
                "Rua" +
                String.fromCharCode(character) +
                "Teste";

            assert.throws(

                () => prepareQuote(f.input),

                {
                    code: "LALAMOVE_ADDRESS_INVALID"
                }
            );
        }
    }
);

test(
    "Regressao: valores monetarios validos",
    () => {

        assert.equal(toCents("8.38"), 838);

        assert.equal(toCents("18.10"), 1810);

        assert.equal(toCents("0.01"), 1);

        assert.equal(toCents("80.00"), 8000);

        assert.equal(toCents(0), 0);

        assert.equal(toCents("12"), 1200);
    }
);

test(
    "Regressao: credenciais com espacos bloqueadas",
    () => {

        const f = fixture();

        f.env.LALAMOVE_API_KEY =
            "pk_test_invalid key";

        assert.throws(

            () => createLalamoveClient(f),

            {
                code: "LALAMOVE_ENVIRONMENT_INVALID"
            }
        );
    }
);

test(
    "Regressao: credenciais com separador invalido bloqueadas",
    () => {

        const f = fixture();

        f.env.LALAMOVE_API_SECRET =
            "sk_test_invalid:secret";

        assert.throws(

            () => createLalamoveClient(f),

            {
                code: "LALAMOVE_ENVIRONMENT_INVALID"
            }
        );
    }
);

test(
    "Regressao: assinatura HMAC utiliza CRLF reais",
    async () => {

        const f = fixture();

        const client = createLalamoveClient({

            env: f.env,

            now: () => NOW,

            async fetchImpl(url, options) {

                const separator =
                    String.fromCharCode(13, 10);

                const canonical = [

                    String(NOW),

                    "POST",

                    "/v3/quotations",

                    "",

                    options.body

                ].join(separator);

                const expected = createHmac(

                    "sha256",

                    f.env.LALAMOVE_API_SECRET

                )
                    .update(canonical, "utf8")
                    .digest("hex");

                assert.equal(

                    options.headers.Authorization,

                    "hmac " +
                        f.env.LALAMOVE_API_KEY +
                        ":" + NOW +
                        ":" + expected
                );

                return {

                    ok: true,

                    status: 201,

                    async json() {

                        return {
                            data: f.response
                        };
                    }
                };
            }
        });

        const quote =
            await client.createQuote(f.input);

        assert.equal(
            quote.feeInCents,
            838
        );
    }
);

test(
    "Regressao: codigo BR RIO normalizado",
    async () => {

        const f = fixture();

        const client = createLalamoveClient({

            env: f.env,

            async fetchImpl() {

                return {

                    ok: true,

                    async json() {

                        return {

                            data: [

                                {

                                    locode: "BR SAO",

                                    services: []
                                },

                                {

                                    locode: "BR RIO",

                                    services: [

                                        {
                                            key: "LALAGO"
                                        },

                                        {
                                            key: "LALAPRO"
                                        }
                                    ]
                                }
                            ]
                        };
                    }
                };
            }
        });

        const services =
            await client.getRioServices();

        assert.deepEqual(

            services.map(item => item.key),

            ["LALAGO", "LALAPRO"]
        );
    }
);

test(
    "Regressao: ambiente alterado bloqueia requisicao",
    async () => {

        const f = fixture();

        let requests = 0;

        const client = createLalamoveClient({

            env: f.env,

            async fetchImpl() {

                requests++;

                throw new Error(
                    "Requisicao indevida"
                );
            }
        });

        f.env.LALAMOVE_ENV =
            "production";

        await assert.rejects(

            client.createQuote(f.input),

            {
                code: "LALAMOVE_ENVIRONMENT_INVALID"
            }
        );

        assert.equal(requests, 0);
    }
);


test(
    "Paradas originais preservadas na cotacao",
    () => {

        const f = fixture();

        const quote = normalizeQuote(

            f.response,

            f.requested,

            NOW
        );

        assert.deepEqual(

            quote.stopIds,

            ["1001", "1002"]
        );
    }
);

test(
    "Destino divergente bloqueia cotacao",
    () => {

        const f = fixture();

        f.response.stops[1]
            .coordinates.lat = "-22.95";

        assert.throws(

            () => normalizeQuote(

                f.response,

                f.requested,

                NOW
            ),

            {
                code:
                    "LALAMOVE_QUOTE_COORDINATES_MISMATCH"
            }
        );
    }
);

test(
    "Origem divergente bloqueia cotacao",
    () => {

        const f = fixture();

        f.response.stops[0]
            .coordinates.lng = "-43.60";

        assert.throws(

            () => normalizeQuote(

                f.response,

                f.requested,

                NOW
            ),

            {
                code:
                    "LALAMOVE_QUOTE_COORDINATES_MISMATCH"
            }
        );
    }
);

test(
    "Paradas invertidas bloqueadas",
    () => {

        const f = fixture();

        f.response.stops.reverse();

        assert.throws(

            () => normalizeQuote(

                f.response,

                f.requested,

                NOW
            ),

            {
                code:
                    "LALAMOVE_QUOTE_COORDINATES_MISMATCH"
            }
        );
    }
);

test(
    "Coordenadas ausentes na resposta bloqueadas",
    () => {

        const f = fixture();

        delete f.response.stops[1]
            .coordinates;

        assert.throws(

            () => normalizeQuote(

                f.response,

                f.requested,

                NOW
            ),

            {
                code:
                    "LALAMOVE_QUOTE_COORDINATES_INVALID"
            }
        );
    }
);

test(
    "Coordenadas nulas bloqueadas",
    () => {

        const f = fixture();

        f.response.stops[1]
            .coordinates.lat = null;

        assert.throws(

            () => normalizeQuote(

                f.response,

                f.requested,

                NOW
            ),

            {
                code:
                    "LALAMOVE_QUOTE_COORDINATES_INVALID"
            }
        );
    }
);

test(
    "Coordenadas fora dos limites bloqueadas",
    () => {

        const f = fixture();

        f.response.stops[1]
            .coordinates.lng = "181";

        assert.throws(

            () => normalizeQuote(

                f.response,

                f.requested,

                NOW
            ),

            {
                code:
                    "LALAMOVE_QUOTE_COORDINATES_INVALID"
            }
        );
    }
);

test(
    "Pequena diferenca de arredondamento permitida",
    () => {

        const f = fixture();

        f.response.stops[1]
            .coordinates.lat = "-22.91001";

        const result = normalizeQuote(

            f.response,

            f.requested,

            NOW
        );

        assert.equal(

            result.feeInCents,

            838
        );
    }
);

"use strict";

const test = require("node:test");

const assert = require("node:assert/strict");

const {

    readDeliverySettings,

    validateDeliverySettingsInput,

    assertNewDeliveryAllowed

} = require(
    "../services/delivery/deliverySettingsPolicy"
);

const {

    quoteForNewDelivery

} = require(
    "../services/delivery/deliveryProvider"
);

const {

    projectIfoodEvents,

    buildIfoodCancellationPayload

} = require(
    "../services/ifood/ifoodLifecyclePolicy"
);

const legacyStore = {

    active: true
};

test("Loja antiga preserva a Uber Direct", () => {

    assert.deepEqual(

        readDeliverySettings(legacyStore),

        {

            provider: "uber_direct",

            enabled: true,

            revision: 0
        }
    );
});

test("Nova configuracao permite pausar entregas", () => {

    const settings =
        validateDeliverySettingsInput({

            provider: "uber_direct",

            enabled: false,

            revision: 0
        });

    assert.equal(settings.enabled, false);
});

test("iFood pode ser selecionado sem ativacao comercial", () => {

    const settings =
        validateDeliverySettingsInput({

            provider: "ifood",

            enabled: false,

            revision: 0
        });

    assert.equal(settings.provider, "ifood");
});

test("Ativacao prematura do iFood bloqueada", () => {

    assert.throws(

        () => validateDeliverySettingsInput({

            provider: "ifood",

            enabled: true,

            revision: 0
        }),

        {

            code: "IFOOD_ACTIVATION_PENDING"
        }
    );
});

test("Credenciais e merchant nao podem ser alterados pela tela", () => {

    assert.throws(

        () => validateDeliverySettingsInput({

            provider: "ifood",

            enabled: false,

            revision: 0,

            merchantId: "outro-merchant"
        })
    );
});

test("Prestador desconhecido bloqueado", () => {

    assert.throws(

        () => validateDeliverySettingsInput({

            provider: "unknown",

            enabled: true,

            revision: 0
        })
    );
});

test("Configuracao invalida nao permite novas entregas", () => {

    assert.throws(

        () => assertNewDeliveryAllowed({

            active: true,

            deliverySettings: {

                provider: "unknown",

                enabled: true,

                revision: 0
            }
        })
    );
});

test("Loja inativa bloqueada", () => {

    assert.throws(

        () => assertNewDeliveryAllowed({

            active: false
        })
    );
});

test("Loja antiga continua cotando pela Uber", async () => {

    let calls = 0;

    const result = await quoteForNewDelivery({

        storeId: "fixture",

        dropoffAddress: {},

        storeModel: {

            findById: async () => legacyStore
        },

        quoteUber: async () => {

            calls++;

            return {

                quoteId: "dqt_fixture",

                feeInCents: 1810,

                currency: "BRL"
            };
        }
    });

    assert.equal(calls, 1);

    assert.equal(result.provider, "uber_direct");

    assert.equal(result.feeInCents, 1810);
});

for (const provider of [
    "uber_direct",
    "ifood"
]) {

    test("Entregas desabilitadas nao acionam API", async () => {

        let calls = 0;

        await assert.rejects(

            quoteForNewDelivery({

                storeId: "fixture",

                dropoffAddress: {},

                storeModel: {

                    findById: async () => ({

                        active: true,

                        deliverySettings: {

                            provider,

                            enabled: false,

                            revision: 1
                        }
                    })
                },

                quoteUber: async () => {

                    calls++;

                    throw new Error(
                        "Chamada proibida"
                    );
                }
            }),

            {

                code: "DELIVERY_UNAVAILABLE"
            }
        );

        assert.equal(calls, 0);
    });
}

test("Alteracao durante a cotacao invalida o resultado", async () => {

    let reads = 0;

    await assert.rejects(

        quoteForNewDelivery({

            storeId: "fixture",

            dropoffAddress: {},

            storeModel: {

                findById: async () => ({

                    active: true,

                    deliverySettings: {

                        provider: "uber_direct",

                        enabled: true,

                        revision: reads++
                    }
                })
            },

            quoteUber: async () => ({

                feeInCents: 1810
            })
        }),

        {

            code: "DELIVERY_UNAVAILABLE"
        }
    );
});

test("Evento CAN confirma cancelamento do iFood", () => {

    const result = projectIfoodEvents([

        {

            code: "CAN",

            fullCode: "CANCELLED",

            createdAt: "2026-12-14T14:23:41.701Z"
        },

        {

            code: "GTO",

            fullCode: "GOING_TO_ORIGIN",

            createdAt: "2026-12-14T14:17:22.854Z"
        }
    ]);

    assert.equal(result.status, "cancelled");

    assert.equal(result.cancellationConfirmed, true);
});

test("Evento antigo nao reabre entrega cancelada", () => {

    const result = projectIfoodEvents([

        {

            code: "CAN",

            fullCode: "CANCELLED",

            createdAt: "2026-12-14T14:23:41.701Z"
        },

        {

            code: "PLC",

            fullCode: "PLACED",

            createdAt: "2026-12-14T14:16:30.957Z"
        }
    ]);

    assert.equal(result.status, "cancelled");
});

test("Evento desconhecido nao altera estado", () => {

    const result = projectIfoodEvents([

        {

            code: "UNKNOWN",

            fullCode: "UNKNOWN",

            createdAt: new Date().toISOString()
        }
    ]);

    assert.equal(result.status, "accepted");

    assert.equal(result.unknownEvents, 1);
});

test("Cancelamento utiliza codigo como string", () => {

    assert.deepEqual(

        buildIfoodCancellationPayload({

            reasons: [

                {
                    cancelCodeId: "877"
                }
            ],

            cancellationCode: "877",

            reason: "Teste de integracao"
        }),

        {

            reason: "Teste de integracao",

            cancellationCode: "877"
        }
    );
});

test("Codigo numerico de cancelamento bloqueado", () => {

    assert.throws(

        () => buildIfoodCancellationPayload({

            reasons: [

                {
                    cancelCodeId: "877"
                }
            ],

            cancellationCode: 877,

            reason: "Teste"
        })
    );
});

test("Motivo nao autorizado bloqueado", () => {

    assert.throws(

        () => buildIfoodCancellationPayload({

            reasons: [

                {
                    cancelCodeId: "877"
                }
            ],

            cancellationCode: "802",

            reason: "Teste"
        })
    );
});

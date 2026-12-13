
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
    assertOnlineCheckoutAllowed,
    confirmOnlineCheckoutAllowed,
    hasStartedOnlinePayment
} = require("../services/stores/onlineCheckoutAccess");

const STORE = "111111111111111111111111";

function fixture() {

    return {

        _id: STORE,

        active: true,

        onlineHours: {

            weekly: Array.from(

                { length: 7 },

                (_, index) => ({

                    weekday: index + 1,

                    closed: false,

                    opensAt: "11:30",

                    closesAt: "19:00"
                })
            ),

            exceptions: [],

            manualClosedUntil: null
        }
    };
}

function at(value) {

    return new Date(value);
}

test("Novo checkout permitido dentro do expediente", () => {

    assert.equal(

        assertOnlineCheckoutAllowed(

            fixture(),

            at("2026-12-14T15:00:00Z")

        ).open,

        true
    );
});

test("Novo checkout bloqueado antes da abertura", () => {

    assert.throws(

        () => assertOnlineCheckoutAllowed(

            fixture(),

            at("2026-12-14T14:29:59Z")
        ),

        {
            code: "ONLINE_STORE_CLOSED",
            statusCode: 409
        }
    );
});

test("Novo checkout bloqueado no horario de fechamento", () => {

    assert.throws(

        () => assertOnlineCheckoutAllowed(

            fixture(),

            at("2026-12-14T22:00:00Z")
        ),

        {
            code: "ONLINE_STORE_CLOSED",
            reason: "outside_hours"
        }
    );
});

test("Suspensao manual bloqueia novos pagamentos", () => {

    const store = fixture();

    store.onlineHours.manualClosedUntil =
        "2026-12-14T18:00:00.000Z";

    assert.throws(

        () => assertOnlineCheckoutAllowed(

            store,

            at("2026-12-14T15:00:00Z")
        ),

        {
            code: "ONLINE_STORE_CLOSED",
            reason: "manual_closed"
        }
    );
});

test("Fim da suspensao libera horario programado", () => {

    const store = fixture();

    store.onlineHours.manualClosedUntil =
        "2026-12-14T18:00:00.000Z";

    assert.equal(

        assertOnlineCheckoutAllowed(

            store,

            at("2026-12-14T18:00:00Z")

        ).open,

        true
    );
});

test("Feriado fechado bloqueia checkout", () => {

    const store = fixture();

    store.onlineHours.exceptions.push({

        date: "2026-12-25",

        closed: true,

        opensAt: null,

        closesAt: null
    });

    assert.throws(

        () => assertOnlineCheckoutAllowed(

            store,

            at("2026-12-25T15:00:00Z")
        ),

        {
            code: "ONLINE_STORE_CLOSED",
            reason: "closed_day"
        }
    );
});

test("Horario especial permite novos pedidos", () => {

    const store = fixture();

    store.onlineHours.exceptions.push({

        date: "2026-12-25",

        closed: false,

        opensAt: "10:00",

        closesAt: "12:00"
    });

    assert.equal(

        assertOnlineCheckoutAllowed(

            store,

            at("2026-12-25T13:30:00Z")

        ).open,

        true
    );
});

test("Loja inativa nao aceita checkout", () => {

    assert.throws(

        () => assertOnlineCheckoutAllowed({

            ...fixture(),

            active: false

        }),

        {
            code: "ONLINE_STORE_CLOSED",
            reason: "store_inactive"
        }
    );
});

test("Configuracao invalida bloqueia checkout", () => {

    assert.throws(

        () => assertOnlineCheckoutAllowed({

            ...fixture(),

            onlineHours: {
                weekly: []
            }

        }),

        {
            code: "ONLINE_STORE_CLOSED",
            reason: "invalid_configuration"
        }
    );
});

test("Loja sem horarios permanece compativel", () => {

    assert.equal(

        assertOnlineCheckoutAllowed({

            active: true,

            onlineHours: null

        }).open,

        true
    );
});

test("Loja inexistente nao aceita novos pedidos", () => {

    assert.throws(

        () => assertOnlineCheckoutAllowed(null),

        { code: "ONLINE_STORE_CLOSED" }
    );
});

test("Fechamento durante cotacao bloqueia persistencia", async () => {

    const store = fixture();

    assert.equal(

        assertOnlineCheckoutAllowed(

            store,

            at("2026-12-14T21:59:00Z")

        ).open,

        true
    );

    await assert.rejects(

        () => confirmOnlineCheckoutAllowed(

            STORE,

            {

                storeModel: {

                    async findById(id) {

                        assert.equal(id, STORE);

                        return store;
                    }
                },

                clock: () =>
                    at("2026-12-14T22:00:00Z")
            }
        ),

        { code: "ONLINE_STORE_CLOSED" }
    );
});

test("Suspensao durante cotacao e consultada novamente", async () => {

    const store = fixture();

    const now =
        at("2026-12-14T15:00:00Z");

    assert.equal(

        assertOnlineCheckoutAllowed(
            store,
            now
        ).open,

        true
    );

    const updated = structuredClone(store);

    updated.onlineHours.manualClosedUntil =
        "2026-12-14T17:00:00.000Z";

    await assert.rejects(

        () => confirmOnlineCheckoutAllowed(

            STORE,

            {

                storeModel: {

                    async findById() {

                        return updated;
                    }
                },

                clock: () => now
            }
        ),

        {
            code: "ONLINE_STORE_CLOSED",
            reason: "manual_closed"
        }
    );
});

test("Falha no banco nao autoriza checkout", async () => {

    await assert.rejects(

        () => confirmOnlineCheckoutAllowed(

            STORE,

            {

                storeModel: {

                    async findById() {

                        throw new Error(
                            "Banco indisponivel"
                        );
                    }
                }
            }
        ),

        /Banco indisponivel/
    );
});

test("Checkout sem tentativa nao possui pagamento iniciado", () => {

    assert.equal(

        hasStartedOnlinePayment({

            checkout: {
                status: "open"
            },

            order: null,

            payment: null,

            attempt: null
        }),

        false
    );
});

test("Tentativa criada sem envio nao possui cobranca iniciada", () => {

    assert.equal(

        hasStartedOnlinePayment({

            order: {
                paymentStatus: "unpaid"
            },

            attempt: {

                status: "creating",

                dispatchStartedAt: null,

                providerPaymentId: null
            }
        }),

        false
    );
});

test("Envio iniciado deve preservar recuperacao", () => {

    assert.equal(

        hasStartedOnlinePayment({

            attempt: {

                dispatchStartedAt: new Date(),

                providerPaymentId: null
            }
        }),

        true
    );
});

test("Cobranca identificada permanece consultavel", () => {

    assert.equal(

        hasStartedOnlinePayment({

            attempt: {

                providerPaymentId: "TESTE-123"
            }
        }),

        true
    );
});

test("Pedido pago permanece protegido", () => {

    assert.equal(

        hasStartedOnlinePayment({

            order: {

                paymentStatus: "paid"
            }
        }),

        true
    );
});

test("Pagamento aprovado permanece protegido", () => {

    assert.equal(

        hasStartedOnlinePayment({

            payment: {

                approvedAt: new Date()
            }
        }),

        true
    );
});

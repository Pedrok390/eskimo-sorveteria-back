"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
    buildOnlineFiscalInput
} = require("../services/fiscal/nfceOnlineSale");

const id = value => value.repeat(24);

function fixture() {
    return {
        storeId: id("1"),

        merchantAccount: "test-account",

        order: {
            _id: id("2"),
            store: id("1"),
            checkout: id("3"),
            client: id("4"),

            channel: "online",
            paymentSchemaVersion: 2,
            paymentEnvironment: "test",
            paymentStatus: "paid",

            status: "confirmed",

            stockReservation: {
                status: "consumed"
            },

            fulfillmentMethod: "delivery",

            fiscalDocument: {
                issued: false
            },

            items: [{
                storeProduct: id("5"),
                quantity: 2,
                originalUnitPrice: 30,
                unitPrice: 28.5,
                subtotal: 57
            }],

            originalSubtotal: 60,
            promotionDiscount: 3,
            subtotal: 57,
            adjustedSubtotal: 57,

            serviceFee: {
                amount: 2
            },

            deliveryFee: 18.1,

            total: 77.1
        },

        checkout: {
            _id: id("3"),
            store: id("1"),
            client: id("4"),
            channel: "online",
            fulfillmentMethod: "delivery",
            status: "completed",
            amountInCents: 7710,
            currency: "BRL"
        },

        payments: [{
            _id: id("6"),
            store: id("1"),
            order: id("2"),
            method: "pix",
            status: "approved",
            currency: "BRL",
            amountInCents: 7710,
            changeInCents: 0,
            refundedAmountInCents: 0,
            approvedAttempt: id("7"),
            approvedAt: new Date()
        }],

        attempts: [{
            _id: id("7"),
            payment: id("6"),
            provider: "mercado_pago",
            processingMode: "integrated",
            environment: "test",
            merchantAccount: "test-account",
            status: "approved",
            providerStatus: "approved",
            active: false,
            currency: "BRL",
            refundedAmountInCents: 0,
            amountInCents: 7710,
            externalReference: "checkout-test",
            providerPaymentId: "123456789",
            approvedAt: new Date()
        }]
    };
}

test("Pedido online preserva os valores originais", () => {
    const result = buildOnlineFiscalInput(fixture());

    assert.equal(result.grossCents, 6000);
    assert.equal(result.discountCents, 300);
    assert.equal(result.productsTotalCents, 5700);
    assert.equal(result.serviceFeeCents, 200);
    assert.equal(result.deliveryFeeCents, 1810);
    assert.equal(result.totalCents, 7710);
});

test("Pix online identificado como integrado", () => {
    const result = buildOnlineFiscalInput(fixture());

    assert.equal(
        result.payments[0].type,
        "pix_dynamic"
    );

    assert.equal(
        result.payments[0].integration,
        "integrated"
    );
});

test("Pedido nao pago bloqueado", () => {
    const input = fixture();

    input.order.paymentStatus = "unpaid";

    assert.throws(
        () => buildOnlineFiscalInput(input),

        { code: "NFCE_ONLINE_ORDER_STATE_INVALID" }
    );
});

test("Pedido cancelado bloqueado", () => {
    const input = fixture();

    input.order.status = "cancelled";

    assert.throws(
        () => buildOnlineFiscalInput(input),

        { code: "NFCE_ONLINE_ORDER_STATE_INVALID" }
    );
});

test("Pagamento estornado bloqueado", () => {
    const input = fixture();

    input.payments[0].refundedAmountInCents = 100;

    assert.throws(
        () => buildOnlineFiscalInput(input),

        { code: "NFCE_ONLINE_PAYMENT_STATE_INVALID" }
    );
});

test("Checkout com total divergente bloqueado", () => {
    const input = fixture();

    input.checkout.amountInCents = 8000;

    assert.throws(
        () => buildOnlineFiscalInput(input),

        { code: "NFCE_ONLINE_CHECKOUT_TOTAL_MISMATCH" }
    );
});

test("Conta recebedora divergente bloqueada", () => {
    const input = fixture();

    input.attempts[0].merchantAccount = "other-account";

    assert.throws(
        () => buildOnlineFiscalInput(input),

        { code: "NFCE_ONLINE_ATTEMPT_INVALID" }
    );
});

test("Pedido de outra unidade bloqueado", () => {
    const input = fixture();

    input.order.store = id("8");

    assert.throws(
        () => buildOnlineFiscalInput(input),

        { code: "NFCE_ONLINE_STORE_MISMATCH" }
    );
});

test("Taxa de entrega divergente bloqueada", () => {
    const input = fixture();

    input.order.deliveryFee = 20;

    assert.throws(
        () => buildOnlineFiscalInput(input),

        { code: "NFCE_ONLINE_TOTAL_MISMATCH" }
    );
});

test("Snapshot financeiro deterministico", () => {
    const input = fixture();

    assert.equal(
        buildOnlineFiscalInput(input).snapshotHash,

        buildOnlineFiscalInput(input).snapshotHash
    );
});

test("Nota previamente emitida bloqueada", () => {
    const input = fixture();

    input.order.fiscalDocument.issued = true;

    assert.throws(
        () => buildOnlineFiscalInput(input),

        { code: "NFCE_ONLINE_ALREADY_ISSUED" }
    );
});

test("Validacao financeira nao habilita emissao", () => {
    const result = buildOnlineFiscalInput(fixture());

    assert.equal(result.financialValidated, true);
    assert.equal(result.fiscalPreparationReady, false);
    assert.equal(result.authorized, false);
    assert.equal(result.transmitted, false);
    assert.equal(result.emissionEnabled, false);
});


function simulationFixture() {

    const input = fixture();

    const runId =
        "12345678-1234-4234-8234-123456789abc";

    input.simulation = true;

    input.merchantAccount =
        "eskimo-local-simulation";

    input.checkout.requestId = runId;

    input.checkout.requestHash =
        "local-simulation:" + runId;

    input.checkout.delivery = {

        quoteId: "SIMULATED-" + runId
    };

    input.attempts[0].merchantAccount =
        "eskimo-local-simulation";

    input.attempts[0].providerPaymentId =
        "LOCAL-SIMULATION-" + runId;

    input.attempts[0].statusDetail =
        "local_simulation";

    return input;
}

test("Pagamento simulado reconhecido explicitamente", () => {

    const result =
        buildOnlineFiscalInput(simulationFixture());

    assert.equal(result.financialValidated, true);

    assert.equal(result.simulatedPayment, true);

    assert.equal(result.totalCents, 7710);

    assert.equal(result.fiscalPreparationReady, false);

    assert.equal(result.emissionEnabled, false);
});

test("Simulacao bloqueada no fluxo normal", () => {

    const input = simulationFixture();

    input.simulation = false;

    assert.throws(

        () => buildOnlineFiscalInput(input),

        {
            code:
                "NFCE_ONLINE_SIMULATION_MODE_REQUIRED"
        }
    );
});

test("Identificador simulado divergente bloqueado", () => {

    const input = simulationFixture();

    input.attempts[0].providerPaymentId =
        "LOCAL-SIMULATION-invalid";

    assert.throws(

        () => buildOnlineFiscalInput(input),

        {
            code:
                "NFCE_ONLINE_PROVIDER_PAYMENT_INVALID"
        }
    );
});

test("Checkout simulado sem marcadores validos rejeitado", () => {

    const input = simulationFixture();

    input.checkout.requestHash = "invalid";

    assert.throws(

        () => buildOnlineFiscalInput(input),

        {
            code:
                "NFCE_ONLINE_SIMULATION_INVALID"
        }
    );
});

test("Identificador nao numerico rejeitado no fluxo normal", () => {

    const input = fixture();

    input.attempts[0].providerPaymentId =
        "LOCAL-SIMULATION-invalid";

    assert.throws(

        () => buildOnlineFiscalInput(input),

        {
            code:
                "NFCE_ONLINE_PROVIDER_PAYMENT_INVALID"
        }
    );
});

test("Pagamento simulado sem status de simulacao rejeitado", () => {

    const input = simulationFixture();

    input.attempts[0].statusDetail =
        "accredited";

    assert.throws(

        () => buildOnlineFiscalInput(input),

        {
            code:
                "NFCE_ONLINE_PROVIDER_PAYMENT_INVALID"
        }
    );
});

test("Conta normal nao pode utilizar modo simulado", () => {

    const input = fixture();

    input.simulation = true;

    assert.throws(

        () => buildOnlineFiscalInput(input),

        {
            code:
                "NFCE_ONLINE_SIMULATION_INVALID"
        }
    );
});

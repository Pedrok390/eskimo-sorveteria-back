"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
    buildPdvFiscalInput
} = require("../services/fiscal/nfcePdvSale");

const STORE = "111111111111111111111111";

const ORDER = "222222222222222222222222";

const EMPLOYEE = "333333333333333333333333";

const SALE = "444444444444444444444444";

const REQUEST =
    "12345678-1234-1234-1234-123456789abc";

function fixture() {

    const input = {

        storeId: STORE,

        sale: {

            _id: SALE,

            store: STORE,

            employee: EMPLOYEE,

            order: ORDER,

            environment: "test",

            status: "completed",

            saleType: "fiscal",

            requestId: REQUEST,

            requestHash: "a".repeat(64),

            totalInCents: 2300,

            cashReceivedInCents: 1200,

            cashChangeInCents: 200,

            cashNetInCents: 1000
        },

        order: {

            _id: ORDER,

            store: STORE,

            employee: EMPLOYEE,

            channel: "store",

            status: "completed",

            paymentEnvironment: "test",

            paymentSchemaVersion: 2,

            paymentStatus: "paid",

            fulfillmentMethod: "in_store",

            stockReservation: {
                status: "consumed"
            },

            fiscalDocument: {

                requested: true,

                includeCpf: false,

                cpf: null,

                issued: false
            },

            items: [

                {

                    storeProduct:
                        "555555555555555555555555",

                    quantity: 2,

                    originalUnitPrice: 7,

                    unitPrice: 6.5,

                    subtotal: 13
                },

                {

                    storeProduct:
                        "666666666666666666666666",

                    quantity: 1,

                    originalUnitPrice: 10,

                    unitPrice: 10,

                    subtotal: 10
                }
            ],

            originalSubtotal: 24,

            promotionDiscount: 1,

            subtotal: 23,

            adjustedSubtotal: 23,

            total: 23
        },

        payments: [

            {

                _id: "777777777777777777777777",

                order: ORDER,

                store: STORE,

                employee: EMPLOYEE,

                requestId: REQUEST + ":1",

                method: "debit",

                currency: "BRL",

                status: "approved",

                amountInCents: 1300,

                receivedAmountInCents: 1300,

                changeInCents: 0,

                refundedAmountInCents: 0,

                approvedAttempt:
                    "888888888888888888888888"
            },

            {

                _id: "999999999999999999999999",

                order: ORDER,

                store: STORE,

                employee: EMPLOYEE,

                requestId: REQUEST + ":2",

                method: "cash",

                currency: "BRL",

                status: "approved",

                amountInCents: 1000,

                receivedAmountInCents: 1200,

                changeInCents: 200,

                refundedAmountInCents: 0,

                approvedAttempt:
                    "aaaaaaaaaaaaaaaaaaaaaaaa"
            }
        ]
    };

    input.attempts = input.payments.map(payment => ({

        _id: payment.approvedAttempt,

        payment: payment._id,

        requestId: payment.requestId,

        provider: "manual",

        processingMode: "manual",

        environment: "test",

        currency: "BRL",

        status: "approved",

        amountInCents: payment.amountInCents,

        refundedAmountInCents: 0,

        terminal: payment.method === "cash"

            ? null

            : "bbbbbbbbbbbbbbbbbbbbbbbb"
    }));

    return input;
}

test("Precos e descontos historicos preservados", () => {

    const result = buildPdvFiscalInput(fixture());

    assert.equal(result.grossCents, 2400);

    assert.equal(result.discountCents, 100);

    assert.equal(result.totalCents, 2300);

    assert.equal(result.items[0].unitPriceCents, 700);
});

test("Dinheiro recebido inclui troco corretamente", () => {

    const result = buildPdvFiscalInput(fixture());

    assert.equal(result.changeCents, 200);

    assert.equal(result.payments[1].amountCents, 1200);
});

test("Debito manual permanece nao integrado", () => {

    const result = buildPdvFiscalInput(fixture());

    assert.equal(

        result.payments[0].integration,

        "non_integrated"
    );
});

test("Snapshot da venda possui hash deterministico", () => {

    const input = fixture();

    assert.equal(

        buildPdvFiscalInput(input).saleSnapshotHash,

        buildPdvFiscalInput(input).saleSnapshotHash
    );
});

test("Pedido sem solicitacao fiscal bloqueado", () => {

    const input = fixture();

    input.sale.saleType = "order";

    assert.throws(

        () => buildPdvFiscalInput(input),

        { code: "NFCE_PDV_FISCAL_NOT_REQUESTED" }
    );
});

test("Venda de outra unidade bloqueada", () => {

    const input = fixture();

    input.order.store = "cccccccccccccccccccccccc";

    assert.throws(

        () => buildPdvFiscalInput(input),

        { code: "NFCE_PDV_STORE_MISMATCH" }
    );
});

test("Pagamento estornado bloqueado", () => {

    const input = fixture();

    input.payments[0].refundedAmountInCents = 100;

    assert.throws(

        () => buildPdvFiscalInput(input),

        { code: "NFCE_PDV_PAYMENT_STATE_INVALID" }
    );
});

test("Tentativa de pagamento divergente bloqueada", () => {

    const input = fixture();

    input.attempts[0].amountInCents = 1500;

    assert.throws(

        () => buildPdvFiscalInput(input),

        { code: "NFCE_PDV_ATTEMPT_INVALID" }
    );
});

test("Total historico divergente bloqueado", () => {

    const input = fixture();

    input.order.items[0].subtotal = 14;

    assert.throws(

        () => buildPdvFiscalInput(input),

        { code: "NFCE_PDV_ITEM_TOTAL_MISMATCH" }
    );
});

test("CPF solicitado nao pode ser descartado", () => {

    const input = fixture();

    input.order.fiscalDocument.includeCpf = true;

    assert.throws(

        () => buildPdvFiscalInput(input),

        { code: "NFCE_PDV_CPF_INCONSISTENT" }
    );
});

test("Pix sem classificacao comprovada bloqueado", () => {

    const input = fixture();

    input.payments[0].method = "pix";

    assert.throws(

        () => buildPdvFiscalInput(input),

        { code: "NFCE_PDV_PIX_CLASSIFICATION_REQUIRED" }
    );
});

test("Venda de producao bloqueada", () => {

    const input = fixture();

    input.sale.environment = "production";

    assert.throws(

        () => buildPdvFiscalInput(input),

        { code: "NFCE_PDV_SALE_STATE_INVALID" }
    );
});

test("Nota ja emitida nao pode ser recriada", () => {

    const input = fixture();

    input.order.fiscalDocument.issued = true;

    assert.throws(

        () => buildPdvFiscalInput(input),

        { code: "NFCE_PDV_ALREADY_ISSUED" }
    );
});

test("Preparacao nao autoriza emissao fiscal", () => {

    const result = buildPdvFiscalInput(fixture());

    assert.equal(result.authorized, false);

    assert.equal(result.transmitted, false);

    assert.equal(result.emissionEnabled, false);
});


test("CPF recuperado da venda original", () => {

    const input = fixture();

    input.order.fiscalDocument.includeCpf = true;

    input.order.fiscalDocument.cpf = "12345678909";

    const result = buildPdvFiscalInput(input);

    assert.equal(result.recipientCpf, "12345678909");

    assert.equal(result.totalCents, 2300);
});

test("CPF faz parte do hash da venda", () => {

    const input = fixture();

    const before = buildPdvFiscalInput(input);

    input.order.fiscalDocument.includeCpf = true;

    input.order.fiscalDocument.cpf = "12345678909";

    const after = buildPdvFiscalInput(input);

    assert.notEqual(

        before.saleSnapshotHash,

        after.saleSnapshotHash
    );
});

test("CPF existente sem solicitacao explicita rejeitado", () => {

    const input = fixture();

    input.order.fiscalDocument.cpf = "12345678909";

    assert.throws(

        () => buildPdvFiscalInput(input),

        { code: "NFCE_PDV_CPF_INCONSISTENT" }
    );
});


for (const [method, type] of [
    ["pix", "pix_static"],
    ["pix", "pix_dynamic"],
    ["voucher", "food_voucher"],
    ["voucher", "meal_voucher"],
    ["voucher", "gift_voucher"]
]) {
    test("Pagamento recuperado: " + type, () => {
        const input = fixture();

        input.payments[0].method = method;

        input.attempts[0].fiscalPaymentType = type;

        const result = buildPdvFiscalInput(input);

        assert.equal(result.payments[0].type, type);

        assert.equal(
            result.payments[0].amountCents,
            1300
        );

        assert.equal(result.totalCents, 2300);
    });
}

test("Voucher sem classificacao bloqueado", () => {
    const input = fixture();

    input.payments[0].method = "voucher";

    assert.throws(
        () => buildPdvFiscalInput(input),

        {
            code:
                "NFCE_PDV_VOUCHER_CLASSIFICATION_REQUIRED"
        }
    );
});

test("Classificacao incompativel com pagamento rejeitada", () => {
    const input = fixture();

    input.payments[0].method = "pix";

    input.attempts[0].fiscalPaymentType =
        "meal_voucher";

    assert.throws(
        () => buildPdvFiscalInput(input),

        {
            code:
                "NFCE_PDV_PIX_CLASSIFICATION_REQUIRED"
        }
    );
});

test("Classificacao fiscal integra o hash da venda", () => {
    const input = fixture();

    input.payments[0].method = "pix";

    input.attempts[0].fiscalPaymentType = "pix_static";

    const first = buildPdvFiscalInput(input);

    input.attempts[0].fiscalPaymentType = "pix_dynamic";

    const second = buildPdvFiscalInput(input);

    assert.notEqual(
        first.saleSnapshotHash,
        second.saleSnapshotHash
    );
});


test("Recuperacao fiscal de desconto e acrescimo manuais", () => {
    const input = fixture();

    input.order.manualDiscount = {
        amount: 1.01
    };

    input.order.manualSurcharge = {
        amount: 0.50
    };

    input.order.adjustedSubtotal = 22.49;
    input.order.total = 22.49;

    input.sale.totalInCents = 2249;

    input.payments[0].amountInCents = 1249;
    input.payments[0].receivedAmountInCents = 1249;

    input.attempts[0].amountInCents = 1249;

    const result = buildPdvFiscalInput(input);

    assert.equal(result.grossCents, 2400);
    assert.equal(result.discountCents, 201);
    assert.equal(result.surchargeCents, 50);
    assert.equal(result.totalCents, 2249);

    assert.equal(
        result.items.reduce(
            (sum, item) =>
                sum + (item.surchargeCents ?? 0),
            0
        ),
        50
    );
});

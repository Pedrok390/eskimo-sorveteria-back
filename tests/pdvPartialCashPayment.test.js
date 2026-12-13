"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { normalizePayments } =
    require("../controllers/pdvSales");

function cash(
    amountInCents,
    receivedInCents,
    changeInCents
) {

    return {

        method: "cash",

        processingMode: "manual",

        amountInCents,

        receivedInCents,

        changeInCents,

        terminalId: null,

        installments: null,

        pixSource: null
    };
}

function debit(amountInCents) {

    return {

        method: "debit",

        processingMode: "manual",

        amountInCents,

        receivedInCents: amountInCents,

        changeInCents: 0,

        terminalId: "111111111111111111111111",

        installments: null,

        pixSource: null
    };
}

test("Dinheiro parcial com troco seguido de debito", () => {

    const result = normalizePayments([

        cash(2850, 5000, 2150),

        debit(2850)

    ], 5700);

    assert.equal(result.length, 2);

    assert.equal(result[0].amountInCents, 2850);

    assert.equal(result[0].receivedInCents, 5000);

    assert.equal(result[0].changeInCents, 2150);

    assert.equal(result[1].amountInCents, 2850);
});

test("Pagamento integral em dinheiro com troco", () => {

    const result = normalizePayments([

        cash(2850, 5000, 2150)

    ], 2850);

    assert.equal(result[0].changeInCents, 2150);
});

test("Dois pagamentos parciais em dinheiro com troco", () => {

    const result = normalizePayments([

        cash(2850, 5000, 2150),

        cash(2850, 3000, 150)

    ], 5700);

    assert.equal(

        result.reduce(
            (sum, item) => sum + item.changeInCents,
            0
        ),

        2300
    );
});

test("Troco incorreto rejeitado", () => {

    assert.throws(() => normalizePayments([

        cash(2850, 5000, 2000),

        debit(2850)

    ], 5700));
});

test("Dinheiro recebido inferior ao pagamento rejeitado", () => {

    assert.throws(() => normalizePayments([

        cash(2850, 2000, 0),

        debit(2850)

    ], 5700));
});

test("Pagamento parcial nao quita venda inteira", () => {

    assert.throws(() => normalizePayments([

        cash(2850, 5000, 2150)

    ], 5700));
});

test("Troco em pagamento eletronico rejeitado", () => {

    assert.throws(() => normalizePayments([

        {
            ...debit(2850),

            receivedInCents: 5000,

            changeInCents: 2150
        }

    ], 2850));
});

test("Valor aplicado superior ao saldo rejeitado", () => {

    assert.throws(() => normalizePayments([

        cash(6000, 6000, 0)

    ], 5700));
});

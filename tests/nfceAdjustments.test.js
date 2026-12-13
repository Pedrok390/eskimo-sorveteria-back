"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
    distribute,
    allocateAdjustments
} = require("../services/fiscal/nfceAdjustments");

function fixture() {
    return [
        {
            quantity: 1,
            unitPriceCents: 2850,
            discountCents: 0
        },
        {
            quantity: 1,
            unitPriceCents: 2850,
            discountCents: 0
        }
    ];
}

test("Desconto dividido entre dois produtos", () => {
    const result =
        allocateAdjustments(fixture(), 500, 0);

    assert.equal(result.items[0].discountCents, 250);
    assert.equal(result.items[1].discountCents, 250);
    assert.equal(result.totalCents, 5200);
});

test("Desconto e acrescimo combinados", () => {
    const result =
        allocateAdjustments(fixture(), 500, 200);

    assert.equal(result.items[0].surchargeCents, 100);
    assert.equal(result.items[1].surchargeCents, 100);
    assert.equal(result.totalCents, 5400);
});

test("Rateio nao perde centavos", () => {
    assert.deepEqual(
        distribute(100, [1, 1, 1]),
        [34, 33, 33]
    );
});

test("Rateio proporcional a valores diferentes", () => {
    assert.deepEqual(
        distribute(100, [1, 3]),
        [25, 75]
    );
});

test("Desconto promocional anterior preservado", () => {
    const items = fixture();

    items[0].discountCents = 100;

    const result =
        allocateAdjustments(items, 500, 0);

    assert.equal(
        result.items.reduce(
            (sum, item) =>
                sum + item.discountCents,
            0
        ),
        600
    );

    assert.equal(result.totalCents, 5100);
});

test("Desconto integral rejeitado nesta versao", () => {
    assert.throws(
        () => allocateAdjustments(
            fixture(),
            5700,
            0
        ),

        { code: "NFCE_ADJUSTMENT_DISCOUNT_LIMIT" }
    );
});

test("Ajuste negativo rejeitado", () => {
    assert.throws(
        () => allocateAdjustments(
            fixture(),
            -100,
            0
        ),

        { code: "NFCE_ADJUSTMENT_AMOUNT_INVALID" }
    );
});

test("Venda sem ajustes preservada", () => {
    assert.deepEqual(
        allocateAdjustments(fixture()).items,
        fixture()
    );
});

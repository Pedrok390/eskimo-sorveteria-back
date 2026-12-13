"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
    normalizePdvAdjustments,
    applyPdvAdjustments
} = require("../utils/pdvManualAdjustments");

function fixture() {
    return {
        channel: "store",

        items: [
            {
                quantity: 1,
                originalUnitPrice: 30,
                unitPrice: 28.5
            },
            {
                quantity: 1,
                originalUnitPrice: 30,
                unitPrice: 28.5
            }
        ],

        originalSubtotal: 60,
        promotionDiscount: 3,
        subtotal: 57,
        manualDiscount: 0,
        manualSurcharge: 0,
        adjustedSubtotal: 57,
        total: 57
    };
}

test("Desconto e acrescimo aplicados apos promocao", () => {
    const result = applyPdvAdjustments(
        fixture(),
        {
            manualDiscountCents: 500,
            manualSurchargeCents: 200
        }
    );

    assert.equal(result.total, 54);
    assert.equal(result.manualDiscount, 5);
    assert.equal(result.manualSurcharge, 2);
    assert.equal(result.promotionDiscount, 3);
    assert.equal(result.subtotal, 57);
});

test("Desconto superior ao subtotal bloqueado", () => {
    assert.throws(() => applyPdvAdjustments(
        fixture(),
        { manualDiscountCents: 5800 }
    ));
});

test("Desconto integral bloqueado", () => {
    assert.throws(() => applyPdvAdjustments(
        fixture(),
        { manualDiscountCents: 5700 }
    ));
});

test("Valores negativos rejeitados", () => {
    assert.throws(() => normalizePdvAdjustments({
        manualDiscountCents: -100
    }));
});

test("Valores fracionarios em centavos rejeitados", () => {
    assert.throws(() => normalizePdvAdjustments({
        manualSurchargeCents: 2.5
    }));
});

test("Strings monetarias rejeitadas no backend", () => {
    assert.throws(() => normalizePdvAdjustments({
        manualDiscountCents: "500"
    }));
});

test("Venda sem ajustes permanece inalterada", () => {
    const input = fixture();

    assert.equal(
        applyPdvAdjustments(input, {}),
        input
    );
});

test("Ajustes nao modificam precos historicos", () => {
    const input = fixture();

    const result = applyPdvAdjustments(
        input,
        { manualDiscountCents: 500 }
    );

    assert.deepEqual(result.items, input.items);
    assert.equal(result.total, 52);
    assert.equal(input.total, 57);
});

"use strict";

const {
    allocateAdjustments
} = require("../services/fiscal/nfceAdjustments");

const MAX_AMOUNT = 1000000000;

function fail(message) {
    throw Object.assign(
        new Error(message),
        { statusCode: 400 }
    );
}

function amount(value) {
    if (
        !Number.isSafeInteger(value) ||
        value < 0 ||
        value > MAX_AMOUNT
    ) {
        fail("Valor do ajuste manual inválido.");
    }

    return value;
}

function toCents(value) {
    if (
        typeof value !== "number" ||
        !Number.isFinite(value)
    ) {
        fail("Valor monetário inválido.");
    }

    const cents = Math.round(value * 100);

    if (
        Math.abs(value * 100 - cents) > 0.000001
    ) {
        fail("Valor monetário inválido.");
    }

    return amount(cents);
}

function normalizePdvAdjustments(body = {}) {
    return {
        manualDiscountCents: amount(
            body.manualDiscountCents === undefined
                ? 0
                : body.manualDiscountCents
        ),

        manualSurchargeCents: amount(
            body.manualSurchargeCents === undefined
                ? 0
                : body.manualSurchargeCents
        )
    };
}

function applyPdvAdjustments(calculation, input) {
    const {
        manualDiscountCents,
        manualSurchargeCents
    } = normalizePdvAdjustments(input);

    if (
        manualDiscountCents === 0 &&
        manualSurchargeCents === 0
    ) {
        return calculation;
    }

    const subtotal = toCents(
        calculation.subtotal
    );

    if (
        calculation.channel !== "store" ||
        !Array.isArray(calculation.items) ||
        toCents(calculation.total) !== subtotal ||
        toCents(calculation.adjustedSubtotal) !== subtotal ||
        toCents(calculation.manualDiscount ?? 0) !== 0 ||
        toCents(calculation.manualSurcharge ?? 0) !== 0
    ) {
        fail("Cálculo original da venda incompatível.");
    }

    const items = calculation.items.map(item => {
        const original = toCents(
            item.originalUnitPrice
        );

        const effective = toCents(
            item.unitPrice
        );

        if (
            !Number.isSafeInteger(item.quantity) ||
            item.quantity < 1 ||
            effective > original
        ) {
            fail("Produto com valor inválido.");
        }

        return {
            quantity: item.quantity,

            unitPriceCents: original,

            discountCents:
                (original - effective) * item.quantity
        };
    });

    let adjusted;

    try {
        adjusted = allocateAdjustments(
            items,
            manualDiscountCents,
            manualSurchargeCents
        );
    } catch {
        fail(
            "Desconto ou acréscimo incompatível " +
            "com os valores dos produtos."
        );
    }

    const total = amount(
        subtotal -
        manualDiscountCents +
        manualSurchargeCents
    );

    if (
        total <= 0 ||
        total !== adjusted.totalCents
    ) {
        fail("Total da venda inválido.");
    }

    return {
        ...calculation,

        manualDiscount:
            manualDiscountCents / 100,

        manualSurcharge:
            manualSurchargeCents / 100,

        adjustedSubtotal: total / 100,

        total: total / 100
    };
}

module.exports = {
    normalizePdvAdjustments,
    applyPdvAdjustments
};

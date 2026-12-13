"use strict";

const MAX_AMOUNT = 1000000000;

function fail(code) {
    throw Object.assign(
        new Error(code),
        { code }
    );
}

function amount(value, minimum = 0) {
    if (
        !Number.isSafeInteger(value) ||
        value < minimum ||
        value > MAX_AMOUNT
    ) {
        fail("NFCE_ADJUSTMENT_AMOUNT_INVALID");
    }

    return value;
}

// Distribuir os centavos restantes
// pelos maiores restos proporcionais.

function distribute(total, weights) {
    amount(total);

    if (
        !Array.isArray(weights) ||
        weights.length === 0 ||
        weights.length > 500
    ) {
        fail("NFCE_ADJUSTMENT_WEIGHTS_INVALID");
    }

    weights.forEach(weight => amount(weight));

    if (total === 0) {
        return weights.map(() => 0);
    }

    const denominator = weights.reduce(
        (sum, weight) => sum + BigInt(weight),
        0n
    );

    if (denominator <= 0n) {
        fail("NFCE_ADJUSTMENT_BASE_INVALID");
    }

    const entries = weights.map((weight, index) => {
        const numerator =
            BigInt(total) * BigInt(weight);

        return {
            index,

            value: Number(
                numerator / denominator
            ),

            remainder:
                numerator % denominator
        };
    });

    let remaining = total - entries.reduce(
        (sum, item) => sum + item.value,
        0
    );

    const ranked = [...entries].sort((a, b) => {
        if (a.remainder === b.remainder) {
            return a.index - b.index;
        }

        return a.remainder > b.remainder
            ? -1
            : 1;
    });

    for (const item of ranked) {
        if (remaining === 0) break;

        item.value++;
        remaining--;
    }

    if (remaining !== 0) {
        fail("NFCE_ADJUSTMENT_ALLOCATION_FAILED");
    }

    return entries.map(item => item.value);
}

// =====================================
// DISTRIBUIR AJUSTES ENTRE PRODUTOS
// =====================================

function allocateAdjustments(
    items,
    manualDiscountCents = 0,
    manualSurchargeCents = 0
) {
    amount(manualDiscountCents);
    amount(manualSurchargeCents);

    if (
        !Array.isArray(items) ||
        items.length === 0 ||
        items.length > 500
    ) {
        fail("NFCE_ADJUSTMENT_ITEMS_INVALID");
    }

    const bases = items.map(item => {
        const quantity = amount(item.quantity, 1);

        const price = amount(
            item.unitPriceCents,
            1
        );

        const discount = amount(
            item.discountCents ?? 0
        );

        const gross = amount(
            quantity * price,
            1
        );

        return amount(
            gross - discount,
            1
        );
    });

    // Preservar pelo menos um centavo
    // liquido por item nesta versao.

    const capacities = bases.map(
        base => base - 1
    );

    const capacity = amount(
        capacities.reduce(
            (sum, value) => sum + value,
            0
        )
    );

    if (manualDiscountCents > capacity) {
        fail("NFCE_ADJUSTMENT_DISCOUNT_LIMIT");
    }

    const discounts = distribute(
        manualDiscountCents,
        capacities
    );

    const remainingBases = bases.map(
        (base, index) =>
            base - discounts[index]
    );

    const surcharges = distribute(
        manualSurchargeCents,
        remainingBases
    );

    const allocated = items.map((item, index) => ({
        ...item,

        discountCents: amount(
            (item.discountCents ?? 0) +
            discounts[index]
        ),

        ...(surcharges[index] > 0

            ? {
                surchargeCents:
                    surcharges[index]
            }

            : {})
    }));

    const totalCents = amount(
        bases.reduce(
            (sum, value) => sum + value,
            0
        ) -
        manualDiscountCents +
        manualSurchargeCents,
        1
    );

    return {
        items: allocated,
        totalCents,
        manualDiscountCents,
        manualSurchargeCents
    };
}

module.exports = {
    distribute,
    allocateAdjustments
};

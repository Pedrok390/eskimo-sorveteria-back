"use strict";

const MAX_LINES = 50;
const MAX_PRODUCT_QUANTITY = 100;

function isObjectId(value) {

    return (
        typeof value === "string" &&
        /^[a-f0-9]{24}$/i.test(value)
    );
}

function validateOnlineItems(items) {

    if (
        !Array.isArray(items) ||
        items.length === 0 ||
        items.length > MAX_LINES
    ) {

        return {
            valid: false,
            code: "ONLINE_CART_INVALID"
        };
    }

    const quantities = new Map();
    const normalized = [];

    for (const item of items) {

        if (
            !item ||
            typeof item !== "object" ||
            Array.isArray(item) ||
            !isObjectId(item.productId) ||
            !Number.isSafeInteger(item.quantity) ||
            item.quantity < 1 ||
            item.quantity > MAX_PRODUCT_QUANTITY
        ) {

            return {
                valid: false,
                code: "ONLINE_CART_INVALID"
            };
        }

        const productId =
            item.productId.toLowerCase();

        const total =
            (quantities.get(productId) || 0) +
            item.quantity;

        if (total > MAX_PRODUCT_QUANTITY) {

            return {
                valid: false,
                code: "ONLINE_CART_QUANTITY_LIMIT"
            };
        }

        quantities.set(productId, total);

        // Descartar campos enviados pelo navegador
        // que nao pertencem ao contrato do carrinho.

        normalized.push({
            productId,
            quantity: item.quantity
        });
    }

    return {
        valid: true,
        items: normalized
    };
}

module.exports = {
    MAX_LINES,
    MAX_PRODUCT_QUANTITY,
    isObjectId,
    validateOnlineItems
};

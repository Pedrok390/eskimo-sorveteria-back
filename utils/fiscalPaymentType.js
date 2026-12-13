"use strict";

const TYPES = Object.freeze({
    pix: Object.freeze([
        "pix_static",
        "pix_dynamic"
    ]),

    voucher: Object.freeze([
        "food_voucher",
        "meal_voucher",
        "gift_voucher"
    ])
});

const ALL_TYPES = Object.freeze(
    Object.values(TYPES).flat()
);

function validFiscalPaymentType(method, type) {
    return Object.hasOwn(TYPES, method) &&
        TYPES[method].includes(type);
}

function requiresFiscalPaymentType(method) {
    return Object.hasOwn(TYPES, method);
}

module.exports = {
    ALL_TYPES,
    validFiscalPaymentType,
    requiresFiscalPaymentType
};

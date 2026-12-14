"use strict";

const { randomUUID } = require("node:crypto");

const {

    ifoodError,

    validateMerchantId,

    validateCoordinates

} = require("./ifoodPolicy");

const UUID_PATTERN =
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function invalid(code, statusCode = 400) {

    throw ifoodError(
        code,
        statusCode
    );
}

function text(value, maximum, optional = false) {

    if (optional && (value === undefined || value === null)) {
        return "";
    }

    if (
        typeof value !== "string" ||
        /[\u0000-\u001f\u007f]/.test(value)
    ) {

        invalid("IFOOD_ORDER_TEXT_INVALID");
    }

    const normalized = value.trim().replace(/\s+/g, " ");

    if (
        normalized.length > maximum ||
        (!optional && !normalized)
    ) {

        invalid("IFOOD_ORDER_TEXT_INVALID");
    }

    return normalized;
}

function cents(value) {

    if (
        !Number.isSafeInteger(value) ||
        value < 0
    ) {

        invalid("IFOOD_ORDER_AMOUNT_INVALID");
    }

    return value;
}

function normalizePhone(phone) {

    if (typeof phone !== "string") {

        invalid("IFOOD_CUSTOMER_PHONE_INVALID");
    }

    if (!/^[+\d ()-]+$/.test(phone)) {

        invalid("IFOOD_CUSTOMER_PHONE_INVALID");
    }

    let digits = phone.replace(/\D/g, "");

    if (
        [12, 13].includes(digits.length) &&
        digits.startsWith("55")
    ) {

        digits = digits.slice(2);
    }

    if (!/^[1-9]\d{9,10}$/.test(digits)) {

        invalid("IFOOD_CUSTOMER_PHONE_INVALID");
    }

    return {

        countryCode: "55",

        areaCode: digits.slice(0, 2),

        number: digits.slice(2),

        type: "CUSTOMER"
    };
}

function normalizeAddress(address) {

    const postalCode = text(
        address?.zipCode,
        9
    );

    if (!/^\d{5}-?\d{3}$/.test(postalCode)) {

        invalid("IFOOD_POSTAL_CODE_INVALID");
    }

    const state = text(
        address?.state,
        2
    ).toUpperCase();

    if (!/^(AC|AL|AP|AM|BA|CE|DF|ES|GO|MA|MT|MS|MG|PA|PB|PR|PE|PI|RJ|RN|RS|RO|RR|SC|SP|SE|TO)$/.test(state)) {

        invalid("IFOOD_STATE_INVALID");
    }

    const coordinates = validateCoordinates(

        address?.coordinates?.latitude,

        address?.coordinates?.longitude
    );

    const result = {

        postalCode: postalCode.replace(/\D/g, ""),

        streetNumber: text(address?.number, 30),

        streetName: text(address?.street, 50),

        neighborhood: text(address?.neighborhood, 50),

        city: text(address?.city, 50),

        state,

        country: "BR",

        coordinates
    };

    const complement = text(
        address?.complement,
        50,
        true
    );

    const reference = text(
        address?.reference,
        70,
        true
    );

    if (complement) {

        result.complement = complement;
    }

    if (reference) {

        result.reference = reference;
    }

    return result;
}

function validateQuote({

    quote,

    merchantId,

    coordinates,

    now

}) {

    if (

        quote?.provider !== "ifood" ||

        quote.environment !== "test" ||

        quote.merchantId !== merchantId ||

        quote.currency !== "BRL" ||

        typeof quote.quoteId !== "string" ||

        !UUID_PATTERN.test(quote.quoteId)

    ) {

        invalid("IFOOD_ORDER_QUOTE_INVALID", 409);
    }

    const expiration = Date.parse(
        quote.expiresAt
    );

    if (
        !Number.isFinite(expiration) ||
        expiration <= now
    ) {

        invalid("IFOOD_ORDER_QUOTE_EXPIRED", 409);
    }

    if (

        quote.coordinates?.latitude !==
            coordinates.latitude ||

        quote.coordinates?.longitude !==
            coordinates.longitude

    ) {

        invalid(
            "IFOOD_ORDER_QUOTE_ADDRESS_MISMATCH",
            409
        );
    }

    return cents(
        quote.feeInCents
    );
}

// =====================================
// MONTAR PEDIDO PRE-PAGO
// =====================================

function prepareIfoodOrder({

    merchantId,

    order,

    quote,

    preparationSeconds = 0,

    now = Date.now()

}) {

    const id = validateMerchantId(merchantId);

    if (

        order?.paymentStatus !== "paid" ||

        order?.stockReservationStatus !== "consumed" ||

        order?.status !== "preparing"

    ) {

        invalid(
            "IFOOD_ORDER_NOT_READY",
            409
        );
    }

    if (

        typeof order.orderId !== "string" ||

        !/^[a-f0-9]{24}$/i.test(order.orderId)

    ) {

        invalid("IFOOD_LOCAL_ORDER_INVALID");
    }

    if (

        !Number.isSafeInteger(preparationSeconds) ||

        preparationSeconds < 0 ||

        preparationSeconds > 7200

    ) {

        invalid("IFOOD_PREPARATION_TIME_INVALID");
    }

    const address = normalizeAddress(
        order.customer?.address
    );

    const quoteFee = validateQuote({

        quote,

        merchantId: id,

        coordinates: address.coordinates,

        now
    });

    const deliveryFee = cents(
        order.deliveryFeeInCents
    );

    if (deliveryFee !== quoteFee) {

        invalid(
            "IFOOD_DELIVERY_FEE_CHANGED",
            409
        );
    }

    if (

        !Array.isArray(order.items) ||

        order.items.length < 1 ||

        order.items.length > 50

    ) {

        invalid("IFOOD_ORDER_ITEMS_INVALID");
    }

    let subtotal = 0;

    const items = order.items.map(item => {

        if (

            !Number.isSafeInteger(item?.quantity) ||

            item.quantity < 1 ||

            item.quantity > 100

        ) {

            invalid("IFOOD_ITEM_QUANTITY_INVALID");
        }

        const unitPrice = cents(
            item.unitPriceInCents
        );

        const totalPrice = cents(
            unitPrice * item.quantity
        );

        subtotal = cents(
            subtotal + totalPrice
        );

        return {

            id: randomUUID(),

            name: text(item.name, 50),

            quantity: item.quantity,

            unitPrice: unitPrice / 100,

            price: totalPrice / 100,

            optionsPrice: 0,

            totalPrice: totalPrice / 100
        };
    });

    const serviceFee = cents(
        order.serviceFeeInCents
    );

    const paidAmount = cents(
        order.paidAmountInCents
    );

    const expectedAmount = cents(
        subtotal + deliveryFee + serviceFee
    );

    if (

        expectedAmount <= 0 ||

        expectedAmount !== paidAmount

    ) {

        invalid(
            "IFOOD_ORDER_AMOUNT_MISMATCH",
            409
        );
    }

    return {

        provider: "ifood",

        environment: "test",

        localOrderId: order.orderId,

        merchantId: id,

        method: "POST",

        path:

            "/shipping/v1.0/merchants/" +

            encodeURIComponent(id) +

            "/orders",

        body: {

            customer: {

                name: text(order.customer.name, 50),

                phone: normalizePhone(
                    order.customer.phone
                )
            },

            delivery: {

                merchantFee: deliveryFee / 100,

                preparationTime: preparationSeconds,

                quoteId: quote.quoteId,

                deliveryAddress: address
            },

            items

            // Pedido previamente pago.
            // Nao enviar o objeto payments.
        },

        dispatchAllowed: false
    };
}

module.exports = {

    prepareIfoodOrder,

    normalizePhone,

    normalizeAddress
};

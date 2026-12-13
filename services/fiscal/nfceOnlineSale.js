"use strict";

const crypto = require("node:crypto");
const mongoose = require("mongoose");

const Order = require("../../models/orders");
const Checkout = require("../../models/checkouts");
const Payment = require("../../models/payments");
const PaymentAttempt = require("../../models/paymentAttempts");

const {
    isApprovalEnvironment
} = require("../../config/environment");

// =====================================
// VALIDACOES
// =====================================

const SIMULATION_ACCOUNT =
    "eskimo-local-simulation";

const UUID_PATTERN =
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

function fail(code) {
    throw Object.assign(
        new Error(code),
        { code }
    );
}

function identifier(value) {
    const id = String(value ?? "");

    if (!/^[a-f0-9]{24}$/i.test(id)) {
        fail("NFCE_ONLINE_ID_INVALID");
    }

    return id.toLowerCase();
}

function amount(value, minimum = 0) {
    if (
        !Number.isSafeInteger(value) ||
        value < minimum ||
        value > 1000000000
    ) {
        fail("NFCE_ONLINE_AMOUNT_INVALID");
    }

    return value;
}

function toCents(value) {
    if (
        typeof value !== "number" ||
        !Number.isFinite(value)
    ) {
        fail("NFCE_ONLINE_AMOUNT_INVALID");
    }

    const cents = Math.round(value * 100);

    if (
        Math.abs(value * 100 - cents) > 0.000001
    ) {
        fail("NFCE_ONLINE_AMOUNT_INVALID");
    }

    return amount(cents);
}

function guard() {
    if (
        !isApprovalEnvironment(
            mongoose.connection,
            "FISCAL_CERTIFICATE_TEST_ENABLED"
        )
    ) {
        fail("FISCAL_APPROVAL_ENVIRONMENT_REQUIRED");
    }
}

// =====================================
// VALIDAR PEDIDO E CHECKOUT
// =====================================

function validateSimulation(
    checkout,
    merchantAccount,
    simulation
) {

    if (typeof simulation !== "boolean") {

        fail("NFCE_ONLINE_SIMULATION_MODE_INVALID");
    }

    const simulatedCheckout =

        typeof checkout?.requestHash === "string" &&

        checkout.requestHash.startsWith(
            "local-simulation:"
        );

    if (!simulation) {

        if (
            merchantAccount === SIMULATION_ACCOUNT ||
            simulatedCheckout
        ) {

            fail("NFCE_ONLINE_SIMULATION_MODE_REQUIRED");
        }

        return null;
    }

    const runId = checkout?.requestId;

    if (

        merchantAccount !== SIMULATION_ACCOUNT ||

        typeof runId !== "string" ||

        !UUID_PATTERN.test(runId) ||

        checkout.requestHash !==
            "local-simulation:" + runId ||

        checkout.delivery?.quoteId !==
            "SIMULATED-" + runId

    ) {

        fail("NFCE_ONLINE_SIMULATION_INVALID");
    }

    return runId;
}

function validateOrder(storeId, order, checkout) {
    if (!order || !checkout) {
        fail("NFCE_ONLINE_ORDER_NOT_FOUND");
    }

    if (
        identifier(order.store) !== storeId ||
        identifier(checkout.store) !== storeId ||
        identifier(order.checkout) !==
            identifier(checkout._id) ||
        identifier(order.client) !==
            identifier(checkout.client)
    ) {
        fail("NFCE_ONLINE_STORE_MISMATCH");
    }

    if (
        order.channel !== "online" ||
        checkout.channel !== "online" ||
        order.paymentSchemaVersion !== 2 ||
        order.paymentEnvironment !== "test" ||
        order.paymentStatus !== "paid" ||
        order.stockReservation?.status !== "consumed" ||
        checkout.status !== "completed"
    ) {
        fail("NFCE_ONLINE_ORDER_STATE_INVALID");
    }

    if (
        ![
            "confirmed",
            "preparing",
            "out_for_delivery",
            "completed"
        ].includes(order.status)
    ) {
        fail("NFCE_ONLINE_ORDER_STATE_INVALID");
    }

    if (
        !["delivery", "pickup"].includes(
            order.fulfillmentMethod
        ) ||
        order.fulfillmentMethod !==
            checkout.fulfillmentMethod
    ) {
        fail("NFCE_ONLINE_FULFILLMENT_INVALID");
    }

    if (order.fiscalDocument?.issued === true) {
        fail("NFCE_ONLINE_ALREADY_ISSUED");
    }

    if (
        toCents(order.total) !==
            checkout.amountInCents ||
        checkout.currency !== "BRL"
    ) {
        fail("NFCE_ONLINE_CHECKOUT_TOTAL_MISMATCH");
    }
}

// =====================================
// RECUPERAR PRODUTOS E PRECOS
// =====================================

function normalizeItems(order) {
    if (
        !Array.isArray(order.items) ||
        order.items.length === 0 ||
        order.items.length > 200
    ) {
        fail("NFCE_ONLINE_ITEMS_INVALID");
    }

    let grossCents = 0;
    let discountCents = 0;
    let productsTotalCents = 0;

    const items = order.items.map(item => {
        const quantity = item.quantity;

        if (
            !Number.isSafeInteger(quantity) ||
            quantity < 1 ||
            quantity > 100
        ) {
            fail("NFCE_ONLINE_QUANTITY_INVALID");
        }

        const original = amount(
            toCents(item.originalUnitPrice),
            1
        );

        const effective = amount(
            toCents(item.unitPrice),
            1
        );

        const subtotal = toCents(item.subtotal);

        if (
            effective > original ||
            effective * quantity !== subtotal
        ) {
            fail("NFCE_ONLINE_ITEM_TOTAL_MISMATCH");
        }

        const discount =
            (original - effective) * quantity;

        grossCents = amount(
            grossCents + original * quantity
        );

        discountCents = amount(
            discountCents + discount
        );

        productsTotalCents = amount(
            productsTotalCents + subtotal
        );

        return {
            storeProductId:
                identifier(item.storeProduct),

            quantity,

            unitPriceCents: original,

            discountCents: discount
        };
    });

    if (
        grossCents !==
            toCents(order.originalSubtotal) ||

        discountCents !==
            toCents(order.promotionDiscount) ||

        productsTotalCents !==
            toCents(order.subtotal)
    ) {
        fail("NFCE_ONLINE_ITEM_TOTAL_MISMATCH");
    }

    if (
        toCents(order.manualDiscount?.amount ?? 0) !== 0 ||
        toCents(order.manualSurcharge?.amount ?? 0) !== 0 ||
        toCents(order.adjustedSubtotal) !== productsTotalCents
    ) {
        fail("NFCE_ONLINE_ADJUSTMENT_UNSUPPORTED");
    }

    const serviceFeeCents =
        toCents(order.serviceFee?.amount ?? 0);

    const deliveryFeeCents =
        toCents(order.deliveryFee ?? 0);

    const totalCents = amount(
        productsTotalCents +
        serviceFeeCents +
        deliveryFeeCents,
        1
    );

    if (totalCents !== toCents(order.total)) {
        fail("NFCE_ONLINE_TOTAL_MISMATCH");
    }

    if (
        order.fulfillmentMethod === "pickup" &&
        deliveryFeeCents !== 0
    ) {
        fail("NFCE_ONLINE_DELIVERY_FEE_INVALID");
    }

    return {
        items,
        grossCents,
        discountCents,
        productsTotalCents,
        serviceFeeCents,
        deliveryFeeCents,
        totalCents
    };
}

// =====================================
// VALIDAR PAGAMENTOS DO MERCADO PAGO
// =====================================

function normalizePayments(
    storeId,
    order,
    payments,
    attempts,
    merchantAccount,
    simulationRunId
) {
    if (
        !merchantAccount ||
        !Array.isArray(payments) ||
        payments.length === 0 ||
        payments.length > 20 ||
        !Array.isArray(attempts)
    ) {
        fail("NFCE_ONLINE_PAYMENTS_INVALID");
    }

    const attemptMap = new Map();

    for (const attempt of attempts) {
        const id = identifier(attempt._id);

        if (attemptMap.has(id)) {
            fail("NFCE_ONLINE_ATTEMPT_INVALID");
        }

        attemptMap.set(id, attempt);
    }

    let paidCents = 0;

    const providerIds = new Set();
    const paymentIds = new Set();

    const normalized = payments.map(payment => {
        const paymentId = identifier(payment._id);

        if (
            paymentIds.has(paymentId) ||
            identifier(payment.store) !== storeId ||
            identifier(payment.order) !==
                identifier(order._id) ||
            payment.method !== "pix" ||
            payment.status !== "approved" ||
            payment.currency !== "BRL" ||
            payment.refundedAmountInCents !== 0 ||
            payment.changeInCents !== 0 ||
            !payment.approvedAt
        ) {
            fail("NFCE_ONLINE_PAYMENT_STATE_INVALID");
        }

        paymentIds.add(paymentId);

        const attempt = attemptMap.get(
            identifier(payment.approvedAttempt)
        );

        if (
            !attempt ||
            identifier(attempt.payment) !== paymentId ||
            attempt.provider !== "mercado_pago" ||
            attempt.processingMode !== "integrated" ||
            attempt.environment !== "test" ||
            attempt.merchantAccount !== merchantAccount ||
            attempt.status !== "approved" ||
            attempt.providerStatus !== "approved" ||
            attempt.active !== false ||
            attempt.currency !== "BRL" ||
            attempt.refundedAmountInCents !== 0 ||
            attempt.amountInCents !==
                payment.amountInCents ||
            !attempt.externalReference ||
            !attempt.approvedAt
        ) {
            fail("NFCE_ONLINE_ATTEMPT_INVALID");
        }

        const providerPaymentId =
            String(attempt.providerPaymentId ?? "");

        const validProviderPaymentId =

            simulationRunId !== null

                ? (
                    providerPaymentId ===
                        "LOCAL-SIMULATION-" + simulationRunId &&

                    attempt.statusDetail ===
                        "local_simulation"
                )

                : /^\d+$/.test(providerPaymentId);

        if (

            !validProviderPaymentId ||

            providerIds.has(providerPaymentId)

        ) {
            fail("NFCE_ONLINE_PROVIDER_PAYMENT_INVALID");
        }

        providerIds.add(providerPaymentId);

        const amountCents = amount(
            payment.amountInCents,
            1
        );

        paidCents = amount(
            paidCents + amountCents
        );

        return {
            paymentId,

            attemptId:
                identifier(attempt._id),

            type: "pix_dynamic",

            integration: "integrated",

            provider: "mercado_pago",

            providerPaymentId,

            amountCents
        };
    });

    if (paidCents !== toCents(order.total)) {
        fail("NFCE_ONLINE_PAYMENT_TOTAL_MISMATCH");
    }

    return {
        payments: normalized,
        paidCents
    };
}

// =====================================
// SNAPSHOT FINANCEIRO FISCAL
// =====================================

function normalizeDeliveryAddress(address) {

    if (!address || typeof address !== "object") {

        fail("NFCE_ONLINE_DELIVERY_ADDRESS_REQUIRED");
    }

    function field(value, minimum, maximum) {

        if (typeof value !== "string") {

            fail("NFCE_ONLINE_DELIVERY_ADDRESS_INVALID");
        }

        const normalized = value.trim();

        if (
            normalized.length < minimum ||
            normalized.length > maximum ||
            /[\x00-\x1F\x7F]/.test(normalized)
        ) {

            fail("NFCE_ONLINE_DELIVERY_ADDRESS_INVALID");
        }

        return normalized;
    }

    const city = field(address.city, 2, 60);

    const state = field(
        address.state,
        2,
        2
    ).toUpperCase();

    // Escopo experimental limitado
    // ao municipio do Rio de Janeiro.

    if (
        state !== "RJ" ||
        city.toLowerCase() !== "rio de janeiro"
    ) {

        fail("NFCE_ONLINE_DELIVERY_CITY_UNSUPPORTED");
    }

    const rawZipCode = field(
        address.zipCode,
        8,
        9
    );

    if (
        !/^(\d{8}|\d{5}-\d{3})$/.test(rawZipCode)
    ) {

        fail("NFCE_ONLINE_DELIVERY_ADDRESS_INVALID");
    }

    return {

        street: field(address.street, 2, 60),

        number: field(address.number, 1, 60),

        complement: field(
            address.complement ?? "",
            0,
            60
        ),

        neighborhood: field(
            address.neighborhood,
            2,
            60
        ),

        city: "Rio de Janeiro",

        cityCode: "3304557",

        state,

        zipCode: rawZipCode.replace("-", "")
    };
}

// =====================================
// RECUPERAR DESTINATARIO HISTORICO
// =====================================

function buildOnlineDeliveryRecipient(
    order,
    checkout
) {

    if (
        order.fulfillmentMethod !== "delivery" ||
        checkout.fulfillmentMethod !== "delivery"
    ) {

        fail("NFCE_ONLINE_DELIVERY_REQUIRED");
    }

    if (
        checkout.fiscalRecipientConfirmed !== true
    ) {

        fail("NFCE_ONLINE_RECIPIENT_NOT_CONFIRMED");
    }

    const {
        normalizeRecipientCpf
    } = require("./nfceRecipient");

    const recipientCpf = normalizeRecipientCpf(
        checkout.fiscalRecipientCpf
    );

    if (!recipientCpf) {

        fail("NFCE_ONLINE_RECIPIENT_REQUIRED");
    }

    const checkoutAddress =
        normalizeDeliveryAddress(
            checkout.deliveryAddress
        );

    const orderAddress =
        normalizeDeliveryAddress(
            order.customer?.address
        );

    if (
        JSON.stringify(checkoutAddress) !==
        JSON.stringify(orderAddress)
    ) {

        fail("NFCE_ONLINE_DELIVERY_ADDRESS_MISMATCH");
    }

    if (
        checkout.delivery?.feeInCents !==
        toCents(order.deliveryFee)
    ) {

        fail("NFCE_ONLINE_DELIVERY_FEE_MISMATCH");
    }

    return {

        recipientCpf,

        address: checkoutAddress,

        deliveryFeeCents:
            toCents(order.deliveryFee),

        serviceFeeCents:
            toCents(order.serviceFee?.amount ?? 0)
    };
}

function buildOnlineFiscalInput({
    storeId,
    order,
    checkout,
    payments,
    attempts,
    merchantAccount,
    simulation = false,

    includeDeliveryRecipient = false

}) {

    if (
        typeof includeDeliveryRecipient !== "boolean"
    ) {

        fail("NFCE_ONLINE_RECIPIENT_MODE_INVALID");
    }

    storeId = identifier(storeId);

    validateOrder(storeId, order, checkout);

    const simulationRunId =
        validateSimulation(
            checkout,
            merchantAccount,
            simulation
        );

    const products = normalizeItems(order);

    const financial = normalizePayments(
        storeId,
        order,
        payments,
        attempts,
        merchantAccount,
        simulationRunId
    );

    const snapshot = {
        storeId,

        orderId: identifier(order._id),

        checkoutId: identifier(checkout._id),

        fulfillmentMethod:
            order.fulfillmentMethod,

        ...products,

        ...financial,

        ...(includeDeliveryRecipient

            ? {
                deliveryRecipient:
                    buildOnlineDeliveryRecipient(
                        order,
                        checkout
                    )
            }

            : {}),

        ...(simulation

            ? { simulatedPayment: true }

            : {})
    };

    const snapshotHash = crypto
        .createHash("sha256")
        .update(JSON.stringify(snapshot))
        .digest("hex");

    return {
        ...snapshot,

        snapshotHash,

        environment: "homologation",

        financialValidated: true,

        fiscalPreparationReady: false,

        authorized: false,

        transmitted: false,

        emissionEnabled: false
    };
}

// =====================================
// CONSULTAR PEDIDO REGISTRADO
// =====================================

async function readOnlineFiscalInput({
    storeId,
    orderId,
    simulation = false,

    includeDeliveryRecipient = false

}) {

    guard();

    if (
        typeof includeDeliveryRecipient !== "boolean"
    ) {

        fail("NFCE_ONLINE_RECIPIENT_MODE_INVALID");
    }

    storeId = identifier(storeId);
    orderId = identifier(orderId);

    if (
        storeId !==
            process.env.MP_TEST_STORE_ID
    ) {
        fail("NFCE_ONLINE_STORE_MISMATCH");
    }

    const session =
        await mongoose.startSession();

    try {
        let result;

        await session.withTransaction(async () => {
            guard();

            const order = await Order.findOne({
                _id: orderId,
                store: storeId,
                channel: "online"
            }).session(session).lean();

            if (!order) {
                fail("NFCE_ONLINE_ORDER_NOT_FOUND");
            }

            const checkoutQuery =
                Checkout.findOne({
                    _id: order.checkout,
                    store: storeId
                }).session(session);

            if (includeDeliveryRecipient) {

                checkoutQuery.select(
                    "+fiscalRecipientCpf " +
                    "+fiscalRecipientConfirmed"
                );
            }

            const checkout =
                await checkoutQuery.lean();

            const payments =
                await Payment.find({
                    order: orderId,
                    store: storeId
                }).sort({
                    _id: 1
                }).limit(21).session(session).lean();

            const attempts =
                await PaymentAttempt.find({
                    _id: {
                        $in: payments.map(
                            item => item.approvedAttempt
                        ).filter(Boolean)
                    }
                }).limit(21).session(session).lean();

            result = buildOnlineFiscalInput({
                storeId,
                order,
                checkout,
                payments,
                attempts,

                simulation,

                includeDeliveryRecipient,

                merchantAccount:

                    simulation === true

                        ? SIMULATION_ACCOUNT

                        : process.env.MP_TEST_MERCHANT_ACCOUNT
            });
        }, {
            readConcern: {
                level: "snapshot"
            },

            readPreference: "primary"
        });

        guard();

        return result;

    } finally {
        await session.endSession();
    }
}

module.exports = {
    buildOnlineFiscalInput,
    readOnlineFiscalInput
};

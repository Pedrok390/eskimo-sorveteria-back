"use strict";

const crypto = require("node:crypto");

const mongoose = require("mongoose");

const PdvSale = require("../../models/cash/pdvSales");

const Order = require("../../models/orders");

const Payment = require("../../models/payments");

const PaymentAttempt = require("../../models/paymentAttempts");

const {
    isApprovalEnvironment
} = require("../../config/environment");

const MAX_AMOUNT = 1000000000;

function fail(code) {

    throw Object.assign(
        new Error(code),
        { code }
    );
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
// VALIDACOES
// =====================================

function identifier(value) {

    const id = String(value ?? "");

    if (!/^[a-f0-9]{24}$/i.test(id)) {

        fail("NFCE_PDV_ID_INVALID");
    }

    return id.toLowerCase();
}

function amount(value, minimum = 0) {

    if (
        !Number.isSafeInteger(value) ||
        value < minimum ||
        value > MAX_AMOUNT
    ) {

        fail("NFCE_PDV_AMOUNT_INVALID");
    }

    return value;
}

function toCents(value) {

    if (
        typeof value !== "number" ||
        !Number.isFinite(value)
    ) {

        fail("NFCE_PDV_AMOUNT_INVALID");
    }

    const cents = Math.round(value * 100);

    if (
        Math.abs(value * 100 - cents) > 0.000001
    ) {

        fail("NFCE_PDV_AMOUNT_INVALID");
    }

    return amount(cents);
}

// =====================================
// VALIDAR VENDA E PEDIDO
// =====================================

function validateSale(storeId, sale, order) {

    if (!sale || !order) {

        fail("NFCE_PDV_SALE_NOT_FOUND");
    }

    if (
        identifier(sale.store) !== storeId ||
        identifier(order.store) !== storeId ||
        identifier(sale.order) !== identifier(order._id) ||
        identifier(sale.employee) !==
            identifier(order.employee)
    ) {

        fail("NFCE_PDV_STORE_MISMATCH");
    }

    if (
        sale.environment !== "test" ||
        order.paymentEnvironment !== "test" ||
        order.paymentSchemaVersion !== 2 ||
        sale.status !== "completed" ||
        order.status !== "completed" ||
        order.paymentStatus !== "paid" ||
        order.channel !== "store" ||
        order.fulfillmentMethod !== "in_store" ||
        order.stockReservation?.status !== "consumed"
    ) {

        fail("NFCE_PDV_SALE_STATE_INVALID");
    }

    if (
        sale.saleType !== "fiscal" ||
        order.fiscalDocument?.requested !== true
    ) {

        fail("NFCE_PDV_FISCAL_NOT_REQUESTED");
    }

    if (order.fiscalDocument.issued !== false) {

        fail("NFCE_PDV_ALREADY_ISSUED");
    }

    // Nao descartar CPF solicitado pelo consumidor.
    // A identificacao fiscal sera integrada
    // antes de permitir esses documentos.

    const { normalizeRecipientCpf } =
        require("./nfceRecipient");

    const recipientCpf = normalizeRecipientCpf(
        order.fiscalDocument.cpf
    );

    if (

        Boolean(order.fiscalDocument.includeCpf) !==
            Boolean(recipientCpf)

    ) {

        fail("NFCE_PDV_CPF_INCONSISTENT");
    }

    // Nesta etapa, somente vendas presenciais,
    // sem taxas ou ajustes manuais.

    if (
        toCents(order.deliveryFee ?? 0) !== 0 ||
        toCents(order.serviceFee?.amount ?? 0) !== 0
    ) {

        fail("NFCE_PDV_ADJUSTMENT_NOT_SUPPORTED");
    }

    if (
        amount(sale.totalInCents, 1) !==
        toCents(order.total)
    ) {

        fail("NFCE_PDV_TOTAL_MISMATCH");
    }

    if (
        !/^[a-f0-9]{64}$/.test(sale.requestHash || "")
    ) {

        fail("NFCE_PDV_REQUEST_HASH_INVALID");
    }
}

// =====================================
// RECUPERAR PRECOS HISTORICOS
// =====================================

function normalizeItems(order) {

    if (
        !Array.isArray(order.items) ||
        order.items.length === 0 ||
        order.items.length > 200
    ) {

        fail("NFCE_PDV_ITEMS_INVALID");
    }

    let grossCents = 0;
    let discountCents = 0;
    let totalCents = 0;

    const items = order.items.map(item => {

        const quantity = item.quantity;

        if (
            !Number.isSafeInteger(quantity) ||
            quantity < 1 ||
            quantity > 100
        ) {

            fail("NFCE_PDV_QUANTITY_UNSUPPORTED");
        }

        const original =
            amount(toCents(item.originalUnitPrice), 1);

        const effective =
            amount(toCents(item.unitPrice), 1);

        const subtotal =
            toCents(item.subtotal);

        if (
            effective > original ||
            effective * quantity !== subtotal
        ) {

            fail("NFCE_PDV_ITEM_TOTAL_MISMATCH");
        }

        const discount =
            amount((original - effective) * quantity);

        grossCents = amount(
            grossCents + original * quantity
        );

        discountCents = amount(
            discountCents + discount
        );

        totalCents = amount(
            totalCents + subtotal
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
        grossCents !== toCents(order.originalSubtotal) ||
        discountCents !== toCents(order.promotionDiscount) ||
        totalCents !== toCents(order.subtotal)
    ) {

        fail("NFCE_PDV_ITEM_TOTAL_MISMATCH");
    }

    const manualDiscountCents = toCents(
        order.manualDiscount?.amount ?? 0
    );

    const manualSurchargeCents = toCents(
        order.manualSurcharge?.amount ?? 0
    );

    const { allocateAdjustments } =
        require("./nfceAdjustments");

    const adjusted = allocateAdjustments(
        items,
        manualDiscountCents,
        manualSurchargeCents
    );

    if (
        adjusted.totalCents !==
            toCents(order.adjustedSubtotal) ||

        adjusted.totalCents !==
            toCents(order.total)
    ) {
        fail("NFCE_PDV_ITEM_TOTAL_MISMATCH");
    }

    return {
        items: adjusted.items,

        grossCents,

        discountCents:
            discountCents + manualDiscountCents,

        surchargeCents:
            manualSurchargeCents,

        totalCents:
            adjusted.totalCents
    };
}

// =====================================
// RECUPERAR PAGAMENTOS APROVADOS
// =====================================

function normalizePayments(
    storeId,
    sale,
    order,
    payments,
    attempts
) {

    if (
        !Array.isArray(payments) ||
        payments.length === 0 ||
        payments.length > 20 ||
        !Array.isArray(attempts)
    ) {

        fail("NFCE_PDV_PAYMENTS_INVALID");
    }

    const attemptMap = new Map();

    for (const attempt of attempts) {

        const id = identifier(attempt._id);

        if (attemptMap.has(id)) {

            fail("NFCE_PDV_ATTEMPT_INVALID");
        }

        attemptMap.set(id, attempt);
    }

    let paidCents = 0;
    let cashReceived = 0;
    let cashChange = 0;
    let cashNet = 0;

    const requestIds = new Set();

    const normalized = payments.map(payment => {

        if (
            identifier(payment.store) !== storeId ||
            identifier(payment.order) !==
                identifier(order._id) ||
            identifier(payment.employee) !==
                identifier(sale.employee) ||
            payment.status !== "approved" ||
            payment.currency !== "BRL" ||
            payment.refundedAmountInCents !== 0
        ) {

            fail("NFCE_PDV_PAYMENT_STATE_INVALID");
        }

        if (
            typeof payment.requestId !== "string" ||
            !payment.requestId.startsWith(
                sale.requestId + ":"
            ) ||
            requestIds.has(payment.requestId)
        ) {

            fail("NFCE_PDV_PAYMENT_REQUEST_INVALID");
        }

        requestIds.add(payment.requestId);

        const attempt = attemptMap.get(
            identifier(payment.approvedAttempt)
        );

        if (
            !attempt ||
            identifier(attempt.payment) !==
                identifier(payment._id) ||
            attempt.requestId !== payment.requestId ||
            attempt.environment !== "test" ||
            attempt.status !== "approved" ||
            attempt.processingMode !== "manual" ||
            attempt.provider !== "manual" ||
            attempt.currency !== "BRL" ||
            attempt.refundedAmountInCents !== 0 ||
            attempt.amountInCents !==
                payment.amountInCents
        ) {

            fail("NFCE_PDV_ATTEMPT_INVALID");
        }

        const net = amount(payment.amountInCents, 1);

        const received = amount(
            payment.receivedAmountInCents,
            1
        );

        const change = amount(payment.changeInCents);

        if (received - change !== net) {

            fail("NFCE_PDV_PAYMENT_TOTAL_MISMATCH");
        }

        paidCents = amount(paidCents + net);

        if (payment.method === "cash") {

            if (attempt.terminal) {

                fail("NFCE_PDV_ATTEMPT_INVALID");
            }

            cashReceived = amount(cashReceived + received);

            cashChange = amount(cashChange + change);

            cashNet = amount(cashNet + net);

            return {

                type: "cash",

                amountCents: received
            };
        }

        if (
            change !== 0 ||
            received !== net
        ) {

            fail("NFCE_PDV_CHANGE_INVALID");
        }

        if (
            ["credit", "debit"].includes(payment.method)
        ) {

            if (!attempt.terminal) {

                fail("NFCE_PDV_ATTEMPT_INVALID");
            }

            return {

                type: payment.method,

                amountCents: net,

                integration: "non_integrated"
            };
        }

        // A origem direct/terminal nao comprova
        // se o QR Code Pix e estatico ou dinamico.
        //
        // Nao inventar classificacoes fiscais.

        if (
            ["pix", "voucher"].includes(payment.method)
        ) {
            const { validFiscalPaymentType } =
                require("../../utils/fiscalPaymentType");

            const type = attempt.fiscalPaymentType;

            if (!validFiscalPaymentType(payment.method, type)) {

                fail(
                    payment.method === "pix"

                        ? "NFCE_PDV_PIX_CLASSIFICATION_REQUIRED"

                        : "NFCE_PDV_VOUCHER_CLASSIFICATION_REQUIRED"
                );
            }

            if (
                payment.method === "voucher" &&
                !attempt.terminal
            ) {
                fail("NFCE_PDV_ATTEMPT_INVALID");
            }

            return {
                type,

                amountCents: net,

                ...(type === "pix_dynamic"

                    ? { integration: "non_integrated" }

                    : {})
            };
        }

        fail("NFCE_PDV_PAYMENT_UNSUPPORTED");
    });

    if (
        paidCents !== sale.totalInCents ||
        cashReceived !== sale.cashReceivedInCents ||
        cashChange !== sale.cashChangeInCents ||
        cashNet !== sale.cashNetInCents
    ) {

        fail("NFCE_PDV_PAYMENT_TOTAL_MISMATCH");
    }

    return {

        payments: normalized,

        paidCents,

        changeCents: cashChange
    };
}

// =====================================
// MONTAR DADOS FISCAIS DA VENDA
// =====================================

function buildPdvFiscalInput({

    storeId,

    sale,

    order,

    payments,

    attempts

}) {

    storeId = identifier(storeId);

    validateSale(storeId, sale, order);

    const products = normalizeItems(order);

    const financial = normalizePayments(

        storeId,

        sale,

        order,

        payments,

        attempts
    );

    const snapshot = {

        storeId,

        saleId: identifier(sale._id),

        orderId: identifier(order._id),

        requestId: sale.requestId,

        requestHash: sale.requestHash,

        ...(order.fiscalDocument.includeCpf

            ? {

                recipientCpf:
                    require("./nfceRecipient")
                        .normalizeRecipientCpf(
                            order.fiscalDocument.cpf
                        )
            }

            : {}),

        items: products.items,

        payments: financial.payments,

        grossCents: products.grossCents,

        discountCents: products.discountCents,

        ...(products.surchargeCents > 0

            ? {
                surchargeCents:
                    products.surchargeCents
            }

            : {}),

        totalCents: products.totalCents,

        changeCents: financial.changeCents
    };

    const saleSnapshotHash = crypto

        .createHash("sha256")

        .update(JSON.stringify(snapshot))

        .digest("hex");

    return {

        ...snapshot,

        saleSnapshotHash,

        environment: "homologation",

        offlineTest: true,

        authorized: false,

        transmitted: false,

        emissionEnabled: false
    };
}

// =====================================
// CONSULTAR VENDA NO BANCO
// =====================================

async function readPdvFiscalInput({

    storeId,

    saleId

}) {

    guard();

    storeId = identifier(storeId);

    saleId = identifier(saleId);

    const sale = await PdvSale.findOne({

        _id: saleId,

        store: storeId

    }).lean();

    if (!sale) {

        fail("NFCE_PDV_SALE_NOT_FOUND");
    }

    const [order, payments] = await Promise.all([

        Order.findOne({

            _id: sale.order,

            store: storeId

        }).select(

            "store employee channel status " +
            "paymentSchemaVersion paymentEnvironment " +
            "paymentStatus stockReservation " +
            "fulfillmentMethod fiscalDocument " +
            "items originalSubtotal promotionDiscount " +
            "subtotal adjustedSubtotal total deliveryFee " +
            "serviceFee manualDiscount manualSurcharge"

        ).lean(),

        Payment.find({

            order: sale.order,

            store: storeId

        }).sort({

            requestId: 1,

            _id: 1

        }).limit(21).lean()
    ]);

    const attempts = await PaymentAttempt.find({

        _id: {

            $in: payments.map(
                payment => payment.approvedAttempt
            ).filter(Boolean)
        }

    }).limit(21).lean();

    guard();

    return buildPdvFiscalInput({

        storeId,

        sale,

        order,

        payments,

        attempts
    });
}

module.exports = {

    buildPdvFiscalInput,

    readPdvFiscalInput
};

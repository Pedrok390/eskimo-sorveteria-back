
const mongoose = require("mongoose");

const Checkout = require("../../models/checkouts");

const Order = require("../../models/orders");

const Payment = require("../../models/payments");

const PaymentAttempt = require(
    "../../models/paymentAttempts"
);

function checkoutViewError(
    message,
    statusCode = 409
) {

    return Object.assign(

        new Error(message),

        { statusCode }

    );
}

// =====================================
// BUSCAR CHECKOUT DO CLIENTE
// =====================================

async function findCustomerCheckout({

    clientId,

    checkoutId,

    requestId

}) {

    if (!mongoose.isObjectIdOrHexString(clientId)) {

        throw checkoutViewError(
            "Cliente n\u00e3o autenticado",
            401
        );
    }

    const storeId = process.env.MP_TEST_STORE_ID;

    if (!mongoose.isObjectIdOrHexString(storeId)) {

        throw checkoutViewError(
            "Checkout indispon\u00edvel neste ambiente",
            503
        );
    }

    const filter = {

        client: clientId,

        store: storeId,

        channel: "online"

    };

    if (checkoutId) {

        if (
            !mongoose.isObjectIdOrHexString(checkoutId)
        ) {

            throw checkoutViewError(
                "Checkout inválido",
                400
            );
        }

        filter._id = checkoutId;

    } else if (requestId) {

        if (
            typeof requestId !== "string" ||

            !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
                requestId
            )
        ) {

            throw checkoutViewError(
                "Identificador inválido",
                400
            );
        }

        filter.requestId = requestId;

    } else {

        throw checkoutViewError(
            "Identificador obrigatório",
            400
        );
    }

    const checkout =
        await Checkout.findOne(filter);

    if (!checkout) {
        const error = checkoutViewError(
            "Checkout não encontrado",
            404
        );

        error.code = "CHECKOUT_NOT_FOUND";

        throw error;
    }
    return checkout;
}

// =====================================
// CARREGAR CONTEXTO FINANCEIRO
// =====================================

async function getCheckoutContext(checkout) {

    const order = await Order.findOne({

        checkout: checkout._id,

        client: checkout.client,

        store: checkout.store,

        channel: "online",

        paymentSchemaVersion: 2,

        paymentEnvironment: "test"

    });

    let payment = null;

    let attempt = null;

    if (order) {

        const payments = await Payment.find({

            order: order._id,

            store: order.store

        }).limit(2);

        // PRIMEIRA VERSÃO ONLINE:
        // SOMENTE UM PAGAMENTO PIX.

        if (
            payments.length > 1 ||

            (
                payments.length === 1 &&

                payments[0].method !== "pix"
            )
        ) {

            throw checkoutViewError(
                "Estrutura financeira exige verificação"
            );
        }

        payment = payments[0] || null;
    }

    if (payment) {

        const attempts =
            await PaymentAttempt.find({

                payment: payment._id

            }).limit(2);

        if (
            attempts.length > 1 ||

            (
                attempts.length === 1 &&

                (
                    attempts[0].provider !== "mercado_pago" ||

                    attempts[0].environment !== "test" ||

                    attempts[0].merchantAccount !==
                        process.env.MP_TEST_MERCHANT_ACCOUNT
                )
            )
        ) {

            throw checkoutViewError(
                "Tentativa financeira exige verificação"
            );
        }

        attempt = attempts[0] || null;
    }

    return {

        checkout,

        order,

        payment,

        attempt

    };
}

// =====================================
// SERIALIZAR CHECKOUT
// =====================================

function serializeCheckout({

    checkout,

    order,

    payment,

    attempt

}) {

    const showPix = Boolean(

        order?.status === "pending" &&

        order?.paymentStatus === "unpaid" &&

        order?.stockReservation?.status === "reserved" &&

        payment?.status === "processing" &&

        attempt?.active &&

        ["pending", "processing"].includes(
            attempt.status
        ) &&

        attempt.expiresAt &&

        attempt.expiresAt > new Date()

    );

    const requiresRecovery = Boolean(

        attempt?.dispatchStartedAt &&

        !attempt?.providerPaymentId

    );

    return {

        checkoutId: String(checkout._id),

        requestId: checkout.requestId,

        orderId:
            order
                ? String(order._id)
                : null,

        status:
            checkout.status,

        orderStatus:
            order?.status || null,

        paymentStatus:
            order?.paymentStatus || "unpaid",

        amount:
            checkout.amountInCents / 100,

        amountInCents:
            checkout.amountInCents,

        currency:
            checkout.currency,

        deliveryFee:
            checkout.delivery.feeInCents / 100,

        deliveryStatus:
            order?.delivery?.status || null,

        requiresRecovery,

        needsReview: Boolean(

            order?.paymentStatus === "needs_review" ||

            order?.delivery?.status === "quote_review" ||

            checkout.status === "needs_review"

        ),

        paidAt:
            order?.paidAt || null,

        payment:
            payment
                ? {

                    method: payment.method,

                    provider:
                        attempt?.provider || null,

                    status:
                        payment.status,

                    attemptStatus:
                        attempt?.status || null,

                    qrCode:
                        showPix
                            ? attempt.pix?.qrCode || null
                            : null,

                    qrCodeBase64:
                        showPix
                            ? attempt.pix?.qrCodeBase64 || null
                            : null,

                    ticketUrl:
                        showPix
                            ? attempt.pix?.ticketUrl || null
                            : null,

                    expiresAt:
                        attempt?.expiresAt || null,

                    approvedAt:
                        payment.approvedAt || null

                }
                : null

    };
}

// =====================================
// CONSULTAR RESPOSTA ATUALIZADA
// =====================================

async function getCheckoutView(params) {

    const checkout =
        await findCustomerCheckout(params);

    const context =
        await getCheckoutContext(checkout);

    return serializeCheckout(context);
}

module.exports = {

    findCustomerCheckout,

    getCheckoutContext,

    serializeCheckout,

    getCheckoutView

};


const mongoose = require("mongoose");

const Order = require("../../models/orders");

const {
    confirmOnlineCheckoutAllowed
} = require("../stores/onlineCheckoutAccess");
const Payment = require("../../models/payments");
const PaymentAttempt = require("../../models/paymentAttempts");

const {
    createProviderAdapters
} = require("./providerAdapters");

const mercadoPagoGateway = require(
    "./providers/mercadoPago/gateway"
);

const {
    applyProviderResult
} = require("./paymentSyncService");

const {
    normalizeCpf,
    isValidCpf
} = require("../../utils/cpf");

const {
    PAYMENT_STATUS,
    ATTEMPT_STATUS,
    ORDER_PAYMENT_STATUS
} = require("./paymentStatus");

const { getProviderAdapter } =
    createProviderAdapters({
        mercadoPagoGateway
    });

function processorError(message, statusCode = 409) {

    return Object.assign(
        new Error(message),
        { statusCode }
    );
}

// =====================================
// VALIDAR AMBIENTE
// =====================================

function validateEnvironment(storeId) {

    if (
        process.env.PAYMENTS_V2_ENABLED !== "true" ||

        !process.env.MP_TEST_STORE_ID ||

        String(storeId) !== process.env.MP_TEST_STORE_ID ||

        !process.env.MP_TEST_MERCHANT_ACCOUNT ||

        !process.env.MP_TEST_ACCESS_TOKEN ||

        !/^\d+$/.test(
            process.env.MP_TEST_COLLECTOR_ID || ""
        )
    ) {
        throw processorError(
            "Processamento integrado indisponível"
        );
    }
}

// =====================================
// RESERVAR PROCESSAMENTO DA TENTATIVA
// =====================================

async function claimAttempt({

    orderId,
    storeId,
    paymentId,
    attemptId

}) {

    const session = await mongoose.startSession();

    let claimedAttempt;

    try {

        await session.withTransaction(async () => {

            const order = await Order.findOneAndUpdate(
                {
                    _id: orderId,
                    store: storeId,
                    channel: "online",
                    status: "pending",
                    paymentSchemaVersion: 2,
                    paymentEnvironment: "test",
                    "stockReservation.status": "reserved",
                    paymentStatus: {
                        $in: [
                            ORDER_PAYMENT_STATUS.UNPAID,
                            ORDER_PAYMENT_STATUS.PARTIALLY_PAID
                        ]
                    }
                },
                {
                    $inc: {
                        paymentRevision: 1
                    }
                },
                {
                    new: true,
                    session
                }
            );

            if (!order) {
                throw processorError(
                    "Pedido indisponível"
                );
            }

            if (

                order.delivery?.provider === "lalamove" ||

                process.env.LALAMOVE_CHECKOUT_PAYMENT_ENABLED === "true"

            ) {

                const Store =
                    require("../../models/stores");

                const {

                    assertOnlineCheckoutAllowed

                } = require(
                    "../stores/onlineCheckoutAccess"
                );

                const {

                    assertLalamovePayableQuote

                } = require(
                    "../lalamove/lalamovePayableQuotePolicy"
                );

                const store =
                    await Store.findById(
                        order.store
                    ).session(session);

                assertOnlineCheckoutAllowed(

                    store,

                    new Date(),

                    {

                        customerId: order.client,

                        expectedProvider:
                            order.delivery?.provider
                    }
                );

                if (order.delivery?.provider === "lalamove") {

                    if (

                        order.paymentStatus !==
                            ORDER_PAYMENT_STATUS.UNPAID ||

                        order.fulfillmentMethod !== "delivery" ||

                        order.delivery.status !== "quoted" ||

                        order.delivery.deliveryId

                    ) {

                        throw processorError(
                            "Pedido Lalamove indisponivel para pagamento."
                        );
                    }

                    assertLalamovePayableQuote({

                        delivery: order.delivery,

                        expiresAt:
                            order.delivery.quoteExpiresAt
                    });
                }
            }

            const payment = await Payment.findOne({
                _id: paymentId,
                order: order._id,
                store: order.store,
                method: "pix",
                status: PAYMENT_STATUS.PROCESSING,
                approvedAttempt: null,
                approvedAt: null
            }).session(session);

            if (!payment) {
                throw processorError(
                    "Pagamento indisponível"
                );
            }

            claimedAttempt =
                await PaymentAttempt.findOneAndUpdate(
                    {
                        _id: attemptId,
                        payment: payment._id,

                        provider: "mercado_pago",
                        processingMode: "integrated",
                        environment: "test",

                        merchantAccount:
                            process.env.MP_TEST_MERCHANT_ACCOUNT,

                        amountInCents:
                            payment.amountInCents,

                        currency: payment.currency,

                        status: ATTEMPT_STATUS.CREATING,
                        active: true,

                        providerPaymentId: null,
                        dispatchStartedAt: null,

                        expiresAt: {
                            $gt: new Date(
                                Date.now() + 31 * 60 * 1000
                            )
                        }
                    },
                    {
                        $set: {
                            dispatchStartedAt: new Date()
                        }
                    },
                    {
                        new: true,
                        session
                    }
                );

            if (!claimedAttempt) {
                throw processorError(
                    "Tentativa já processada ou indisponível"
                );
            }

        });

        return claimedAttempt;

    } finally {

        await session.endSession();
    }
}

// =====================================
// PROCESSAR PAGAMENTO INTEGRADO
// =====================================

async function processIntegratedPayment({

    orderId,
    storeId,
    paymentId,
    attemptId,
    payer

}) {

    validateEnvironment(storeId);

    if (
        ![
            orderId,
            storeId,
            paymentId,
            attemptId
        ].every(id => mongoose.isValidObjectId(id))
    ) {
        throw processorError(
            "Identificadores inválidos",
            400
        );
    }

    const cpf = normalizeCpf(payer?.cpf);

    const email =
        String(payer?.email || "").trim().toLowerCase();

    if (
        !isValidCpf(cpf) ||
        !email.includes("@")
    ) {
        throw processorError(
            "Dados do pagador inválidos",
            400
        );
    }

    // REGISTRAR INÍCIO DO ENVIO

    if (

        process.env.LALAMOVE_CHECKOUT_PAYMENT_ENABLED !== "true"

    ) {

        await confirmOnlineCheckoutAllowed(storeId);
    }

    const attempt = await claimAttempt({

        orderId,
        storeId,
        paymentId,
        attemptId

    });

    const adapter = getProviderAdapter(
        attempt.provider
    );

    try {

        // REQUISIÇÃO EXTERNA
        // Sempre fora da transação MongoDB.

        const providerResult =
            await adapter.createPayment({

                attempt,

                payer: {
                    email,
                    cpf
                }

            });

        // PERSISTIR RESPOSTA

        return await applyProviderResult({

            orderId,
            storeId,
            paymentId,
            attemptId,
            providerResult

        });

    } catch (error) {

        // Não sabemos necessariamente se
        // a operadora criou a cobrança.
        //
        // A tentativa permanece bloqueada.
        // Não criar outro Pix automaticamente.

        console.error(
            "Processamento integrado interrompido",
            {
                attemptId: String(attempt._id),
                errorName: error.name,

                providerStatus:
                    error.providerStatus || null
            }
        );

        throw processorError(
            "Não foi possível confirmar o resultado. " +
            "A cobrança precisa ser verificada.",
            503
        );
    }
}

// =====================================
// CONSULTAR PAGAMENTO INTEGRADO
// =====================================

async function syncIntegratedPayment({

    orderId,
    storeId,
    paymentId,
    attemptId

}) {

    validateEnvironment(storeId);

    const order = await Order.findOne({
        _id: orderId,
        store: storeId,
        channel: "online",
        paymentSchemaVersion: 2,
        paymentEnvironment: "test"
    });

    if (!order) {
        throw processorError(
            "Pedido não encontrado",
            404
        );
    }

    const payment = await Payment.findOne({
        _id: paymentId,
        order: order._id,
        store: order.store,
        method: "pix"
    });

    if (!payment) {
        throw processorError(
            "Pagamento não encontrado",
            404
        );
    }

    const attempt = await PaymentAttempt.findOne({
        _id: attemptId,
        payment: payment._id,
        provider: "mercado_pago",
        processingMode: "integrated",
        environment: "test",

        merchantAccount:
            process.env.MP_TEST_MERCHANT_ACCOUNT
    });

    if (!attempt?.providerPaymentId) {
        throw processorError(
            "Cobrança externa ainda não identificada"
        );
    }

    const adapter = getProviderAdapter(
        attempt.provider
    );

    const providerResult =
        await adapter.getPayment({ attempt });

    return applyProviderResult({

        orderId,
        storeId,
        paymentId,
        attemptId,
        providerResult

    });
}

module.exports = {

    processIntegratedPayment,

    syncIntegratedPayment

};

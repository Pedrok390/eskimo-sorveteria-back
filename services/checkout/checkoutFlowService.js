
const Checkout = require("../../models/checkouts");

const {
    confirmOnlineCheckoutAllowed,
    hasStartedOnlinePayment
} = require("../stores/onlineCheckoutAccess");

const {
    prepareOnlineCheckout
} = require("./checkoutService");

const {
    createOrderFromCheckout
} = require("../orders/orderService");

const {
    createPayment
} = require("../payments/paymentService");

const {
    createPaymentAttempt
} = require("../payments/paymentAttemptService");

const {
    processIntegratedPayment
} = require("../payments/paymentProcessor");

const {
    recoverIntegratedPayment,

    cancelIntegratedPayment

} = require("../payments/paymentRecoveryService");

const {
    cancelUnpaidOnlineOrder
} = require("../orders/orderCancellationService");

const {
    finalizePaidOrder
} = require("../orders/orderFinalizationService");

const {
    ensureValidDeliveryQuote
} = require("../orders/deliveryQuoteService");

const {

    findCustomerCheckout,

    getCheckoutContext,

    getCheckoutView

} = require("./checkoutViewService");

function flowError(message, statusCode = 409) {

    return Object.assign(

        new Error(message),

        { statusCode }

    );
}

// =====================================
// MONTAR IDENTIFICADORES FINANCEIROS
// =====================================

function getPaymentParams(context) {

    return {

        orderId: context.order._id,

        storeId: context.order.store,

        paymentId: context.payment._id,

        attemptId: context.attempt._id

    };
}

// =====================================
// VALIDAR CONFIGURAÇÃO
// =====================================

function validateConfiguration(storeId) {

    if (

        process.env.PAYMENTS_V2_ENABLED !== "true" ||

        String(storeId) !==
            process.env.MP_TEST_STORE_ID ||

        !process.env.MP_TEST_ACCESS_TOKEN ||

        !process.env.MP_TEST_MERCHANT_ACCOUNT ||

        !process.env.MP_TEST_WEBHOOK_SECRET ||

        !/^\d+$/.test(
            process.env.MP_TEST_COLLECTOR_ID || ""
        )

    ) {

        throw flowError(
            "Checkout indisponível para esta loja",
            503
        );
    }
}

// =====================================
// INICIAR CHECKOUT ONLINE
// =====================================

async function startOnlineCheckout({

    client,

    storeId,

    addressId,

    items,

    cpf,

    fiscalRecipientCpf = null,

    requestId,

    expectedAmountInCents

}) {

    validateConfiguration(storeId);

    // 1. PREPARAR CHECKOUT

    const checkout =
        await prepareOnlineCheckout({

            client,

            storeId,

            addressId,

            items,

            cpf,

            fiscalRecipientCpf,

            requestId,

            expectedAmountInCents,

            method: "pix"

        });

    const viewParams = {

        clientId: client._id,

        checkoutId: checkout._id

    };

    // NÃO REABRIR CHECKOUTS ENCERRADOS.

    if (
        !["open", "submitted"].includes(
            checkout.status
        )
    ) {

        return getCheckoutView(viewParams);
    }

    // 2. CRIAR PEDIDO E RESERVAR ESTOQUE

    const existingContext =
        await getCheckoutContext(checkout);

    // Pagamentos enviados ou confirmados
    // continuam disponiveis para consulta.

    if (hasStartedOnlinePayment(existingContext)) {

        return getCheckoutView(viewParams);
    }

    // Um checkout antigo sem cobranca iniciada
    // nao autoriza gerar Pix fora do expediente.

    await confirmOnlineCheckoutAllowed(

        storeId,

        {

            checkoutContext: {

                customerId: checkout.client,

                expectedProvider:
                    checkout.delivery?.provider
            }
        }
    );

    const order =
        await createOrderFromCheckout({

            checkoutId: checkout._id,

            clientId: client._id,

            storeId

        });

    if (

        order.status !== "pending" ||

        order.paymentStatus !== "unpaid"

    ) {

        return getCheckoutView(viewParams);
    }

    if (
        order.stockReservation?.status !== "reserved"
    ) {

        throw flowError(
            "Pedido sem reserva de estoque"
        );
    }

    // IDENTIFICADOR ESTÁVEL PARA ESTE CHECKOUT.
    // NÃO GERAR UM NOVO UUID A CADA SOLICITAÇÃO.

    const financialRequestId =
        `checkout:${checkout._id}`;

    // 3. CRIAR PAGAMENTO

    const payment = await createPayment({

        orderId: order._id,

        storeId,

        requestId: financialRequestId,

        method: "pix",

        amountInCents:
            checkout.amountInCents

    });

    // 4. CRIAR TENTATIVA

    const attempt =
        await createPaymentAttempt({

            orderId: order._id,

            storeId,

            paymentId: payment._id,

            requestId: financialRequestId,

            provider: "mercado_pago"

        });

    // SE A TENTATIVA JÁ EXISTE,
    // NÃO ENVIAR NOVA COBRANÇA.

    if (

        attempt.dispatchStartedAt ||

        attempt.providerPaymentId ||

        attempt.status !== "creating" ||

        !attempt.active

    ) {

        return getCheckoutView(viewParams);
    }

    // 5. GERAR PIX

    try {

        await processIntegratedPayment({

            orderId: order._id,

            storeId,

            paymentId: payment._id,

            attemptId: attempt._id,

            payer: {

                cpf,

                email: client.email

            }

        });

    } catch (error) {

        // SE O ENVIO JÁ FOI INICIADO,
        // RETORNAR O ESTADO EXISTENTE.
        // NÃO REPETIR A COBRANÇA.

        if (
            [409, 503].includes(error.statusCode)
        ) {

            const current =
                await findCustomerCheckout(
                    viewParams
                );

            const context =
                await getCheckoutContext(
                    current
                );

            if (
                context.attempt?.dispatchStartedAt
            ) {

                return getCheckoutView(
                    viewParams
                );
            }
        }

        throw error;
    }

    // 6. RETORNAR CHECKOUT

    return getCheckoutView(viewParams);
}

// =====================================
// RECUPERAR E ATUALIZAR CHECKOUT
// =====================================

async function refreshOnlineCheckout({

    clientId,

    checkoutId

}) {

    const params = {

        clientId,

        checkoutId

    };

    const checkout =
        await findCustomerCheckout(params);

    const context =
        await getCheckoutContext(checkout);

    if (
        !context.order ||

        !context.payment ||

        !context.attempt?.dispatchStartedAt
    ) {

        return getCheckoutView(params);
    }

    // CONSULTAR OU RECUPERAR COBRANÇA.

    const recovered =
        await recoverIntegratedPayment(

            getPaymentParams(context)

        );

    if (
        recovered.recoveryStatus !== "recovered"
    ) {

        return getCheckoutView(params);
    }

    const order = recovered.order;

    // FINALIZAR PEDIDO PAGO.
    // ALTERNATIVA CASO O WEBHOOK AINDA NÃO
    // TENHA SIDO PROCESSADO.

    if (

        order.paymentStatus === "paid" &&

        order.status === "pending" &&

        order.stockReservation?.status === "reserved"

    ) {

        const quote =
            await ensureValidDeliveryQuote({

                orderId: order._id,

                storeId: order.store

            });

        if (
            quote.status !== "needs_review"
        ) {

            await finalizePaidOrder({

                orderId: order._id,

                storeId: order.store

            });
        }
    }

    return getCheckoutView(params);
}

// =====================================
// CANCELAR CHECKOUT
// =====================================

async function cancelOnlineCheckout({

    clientId,

    checkoutId

}) {

    const params = {

        clientId,

        checkoutId

    };

    let checkout =
        await findCustomerCheckout(params);

    let context =
        await getCheckoutContext(checkout);

    // CANCELAMENTO JÁ CONCLUÍDO.

    if (checkout.status === "cancelled") {

        return getCheckoutView(params);
    }

    // CHECKOUT AINDA SEM PEDIDO.

    if (!context.order) {

        const updated =
            await Checkout.findOneAndUpdate(

                {

                    _id: checkout._id,

                    client: checkout.client,

                    store: checkout.store,

                    status: "open"

                },

                {

                    $set: {
                        status: "cancelled"
                    }

                },

                { new: true }

            );

        if (updated) {

            return getCheckoutView(params);
        }

        // O PEDIDO PODE TER SIDO CRIADO
        // DURANTE A SOLICITAÇÃO.

        checkout =
            await findCustomerCheckout(params);

        context =
            await getCheckoutContext(checkout);

        if (
            checkout.status === "cancelled"
        ) {

            return getCheckoutView(params);
        }

        if (!context.order) {

            throw flowError(
                "Checkout indisponível para cancelamento"
            );
        }
    }

    // NÃO CANCELAR PEDIDOS PAGOS.

    if (

        context.order.paymentStatus !== "unpaid" ||

        context.order.paidAt

    ) {

        throw flowError(
            "Pedido possui pagamento confirmado ou em análise"
        );
    }

    // CANCELAR COBRANÇA EXTERNA, SE EXISTIR.

    if (context.attempt?.dispatchStartedAt) {

        await cancelIntegratedPayment(

            getPaymentParams(context)

        );
    }

    // CANCELAR PEDIDO E LIBERAR ESTOQUE.

    await cancelUnpaidOnlineOrder({

        orderId: context.order._id,

        storeId: context.order.store

    });

    return getCheckoutView(params);
}

module.exports = {

    startOnlineCheckout,

    refreshOnlineCheckout,

    cancelOnlineCheckout

};

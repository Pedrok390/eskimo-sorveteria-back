
const Order = require("../../models/orders");

const Payment = require("../../models/payments");

const PaymentAttempt = require(
    "../../models/paymentAttempts"
);

const gateway = require(
    "../payments/providers/mercadoPago/gateway"
);

const {
    normalizePayment
} = require(
    "../payments/providers/mercadoPago"
);

const {
    applyProviderResult
} = require(
    "../payments/paymentSyncService"
);

const {
    finalizePaidOrder
} = require(
    "../orders/orderFinalizationService"
);

const {
    ensureValidDeliveryQuote
} = require(
    "../orders/deliveryQuoteService"
);

// =====================================
// PROCESSAR EVENTO MERCADO PAGO
// =====================================

async function processMercadoPagoWebhook(event) {

    if (
        process.env.PAYMENTS_V2_ENABLED !== "true" ||

        event.provider !== "mercado_pago" ||

        event.environment !== "test" ||

        event.merchantAccount !==
            process.env.MP_TEST_MERCHANT_ACCOUNT
    ) {

        throw new Error(
            "Evento incompatível com o ambiente"
        );
    }

    // CONSULTAR PAGAMENTO DIRETAMENTE
    // NO MERCADO PAGO.

    const externalPayment =
        await gateway.getPixPayment(

            event.providerPaymentId

        );

    const reference =
        externalPayment.externalReference || "";

    // IDENTIFICAR REFERÊNCIAS DA V2.

    if (
        !/^eskimo-attempt:[a-f0-9]{24}$/i.test(
            reference
        )
    ) {

        return "ignored_reference";
    }

    const attemptId =
        reference.split(":")[1];

    // BUSCAR TENTATIVA.

    const attempt =
        await PaymentAttempt.findOne({

            _id: attemptId,

            externalReference: reference,

            provider: "mercado_pago",

            processingMode: "integrated",

            environment: "test",

            merchantAccount:
                event.merchantAccount

        });

    if (
        !attempt ||
        !attempt.dispatchStartedAt
    ) {

        throw new Error(
            "Tentativa ainda não identificada"
        );
    }

    // BUSCAR PAGAMENTO.

    const payment =
        await Payment.findOne({

            _id: attempt.payment,

            method: "pix"

        });

    if (!payment) {

        throw new Error(
            "Pagamento não encontrado"
        );
    }

    // BUSCAR PEDIDO.

    const order =
        await Order.findOne({

            _id: payment.order,

            store: payment.store,

            channel: "online",

            paymentSchemaVersion: 2,

            paymentEnvironment: "test"

        });

    if (
        !order ||

        String(order.store) !==
            process.env.MP_TEST_STORE_ID
    ) {

        throw new Error(
            "Pedido incompatível"
        );
    }

    // VALIDAR DADOS EXTERNOS.

    const providerResult =
        normalizePayment(

            attempt,

            externalPayment

        );

    // SINCRONIZAR FINANCEIRO.

    const synchronized =
        await applyProviderResult({

            orderId: order._id,

            storeId: order.store,

            paymentId: payment._id,

            attemptId: attempt._id,

            providerResult

        });

    // TRATAR PENDÊNCIAS FINANCEIRAS.

    if (
        synchronized.order.paymentStatus ===
            "needs_review"
    ) {

        return "financial_review";
    }

    // NÃO FINALIZAR PEDIDOS NÃO PAGOS.

    if (
        synchronized.order.paymentStatus !==
            "paid"
    ) {

        return "payment_synchronized";
    }

    // IMPEDIR FINALIZAÇÃO DUPLICADA.

    if (

        synchronized.order.stockReservation.status ===
            "consumed" &&

        [
            "confirmed",
            "preparing",
            "out_for_delivery",
            "completed"
        ].includes(synchronized.order.status)

    ) {

        return "already_finalized";
    }

    // GARANTIR COTAÇÃO VÁLIDA.

    const quoteResult =
        await ensureValidDeliveryQuote({

            orderId: order._id,

            storeId: order.store

        });

    if (
        quoteResult.status === "needs_review"
    ) {

        return "delivery_review";
    }

    // FINALIZAR PEDIDO PAGO.

    await finalizePaidOrder({

        orderId: order._id,

        storeId: order.store

    });

    return "order_finalized";
}

module.exports = {

    processMercadoPagoWebhook

};

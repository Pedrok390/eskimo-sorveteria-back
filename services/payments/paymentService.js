
const mongoose = require("mongoose");

const Order = require("../../models/orders");

const Payment = require("../../models/payments");

const {
    toCents
} = require("../../utils/money");

const {
    PAYMENT_STATUS,
    ORDER_PAYMENT_STATUS
} = require("./paymentStatus");

// =====================================
// FORMAS DE PAGAMENTO SUPORTADAS
// =====================================

const PAYMENT_METHODS = Object.freeze([

    "pix",
    "credit",
    "debit",
    "cash",
    "voucher"

]);

// =====================================
// ERROS DO SERVIÇO
// =====================================

function paymentError(message, statusCode = 400) {

    const error = new Error(message);

    error.statusCode = statusCode;

    return error;
}

// =====================================
// CRIAR PAGAMENTO
// =====================================

async function createPayment({

    orderId,

    storeId,

    requestId,

    method,

    amountInCents

}) {

    // =================================
    // VALIDAÇÕES
    // =================================

    if (
        !mongoose.isValidObjectId(orderId) ||
        !mongoose.isValidObjectId(storeId)
    ) {
        throw paymentError(
            "Pedido ou loja inválidos"
        );
    }

    if (
        typeof requestId !== "string" ||
        !requestId.trim() ||
        requestId.length > 128
    ) {
        throw paymentError(
            "Identificador do pagamento inválido"
        );
    }

    if (!PAYMENT_METHODS.includes(method)) {

        throw paymentError(
            "Forma de pagamento inválida"
        );
    }

    if (
        !Number.isSafeInteger(amountInCents) ||
        amountInCents <= 0
    ) {
        throw paymentError(
            "Valor do pagamento inválido"
        );
    }

    // =================================
    // INICIAR TRANSAÇÃO
    // =================================

    const session = await mongoose.startSession();

    let payment = null;

    try {

        await session.withTransaction(async () => {

            // =================================
            // SERIALIZAR ALTERAÇÕES FINANCEIRAS
            // =================================

            const order = await Order.findOneAndUpdate(

                {
                    _id: orderId,

                    store: storeId,

                    paymentSchemaVersion: 2,

                    paymentEnvironment: "test"
                },

                {
                    $inc: {
                        paymentRevision: 1
                    }
                },

                {
                    new: true,
                    session,
                    runValidators: true
                }
            );

            if (!order) {

                throw paymentError(
                    "Pedido indisponível para pagamento",
                    404
                );
            }

            // =================================
            // VERIFICAR IDEMPOTÊNCIA
            // =================================

            const existingPayment = await Payment
                .findOne({

                    order: order._id,

                    requestId

                })
                .session(session);

            if (existingPayment) {

                if (
                    existingPayment.method !== method ||

                    existingPayment.amountInCents !==
                        amountInCents
                ) {

                    throw paymentError(

                        "Identificador já utilizado " +
                        "com outros dados",

                        409
                    );
                }

                payment = existingPayment;

                return;
            }

            // =================================
            // VALIDAR SITUAÇÃO DO PEDIDO
            // =================================

            if (order.status !== "pending") {

                throw paymentError(
                    "Pedido não aceita novos pagamentos",
                    409
                );
            }

            if (
                ![
                    ORDER_PAYMENT_STATUS.UNPAID,

                    ORDER_PAYMENT_STATUS.PARTIALLY_PAID

                ].includes(order.paymentStatus)
            ) {

                throw paymentError(
                    "Situação financeira incompatível",
                    409
                );
            }

            // =================================
            // CALCULAR VALOR DISPONÍVEL
            // =================================

            const orderTotalInCents = toCents(
                order.total
            );

            const existingPayments = await Payment
                .find({
                    order: order._id
                })
                .select("amountInCents")
                .session(session);

            const allocatedAmountInCents =
                existingPayments.reduce(

                    (total, item) =>

                        total + item.amountInCents,

                    0
                );

            if (
                !Number.isSafeInteger(
                    allocatedAmountInCents
                )
            ) {
                throw paymentError(
                    "Saldo financeiro inconsistente",
                    409
                );
            }

            const availableAmountInCents =

                orderTotalInCents -

                allocatedAmountInCents;

            if (
                amountInCents >
                availableAmountInCents
            ) {

                throw paymentError(

                    "O pagamento ultrapassa " +
                    "o saldo disponível do pedido",

                    409
                );
            }

            // =================================
            // CRIAR PAGAMENTO
            // =================================

            const createdPayments = await Payment.create(

                [
                    {
                        order: order._id,

                        store: order.store,

                        requestId,

                        method,

                        amountInCents,

                        currency: "BRL",

                        status: PAYMENT_STATUS.PENDING
                    }
                ],

                {
                    session
                }
            );

            payment = createdPayments[0];

        });

        return payment;

    } finally {

        await session.endSession();
    }
}

module.exports = {

    createPayment,

    PAYMENT_METHODS

};


const mongoose = require("mongoose");

const Order = require("../../models/orders");
const Payment = require("../../models/payments");
const PaymentAttempt = require("../../models/paymentAttempts");
const User = require("../../models/users");
const Store = require("../../models/stores");

const {
    prepareManualApproval
} = require("./providers/manual");

const {
    resolvePaymentTerminal
} = require("./terminalService");

const {
    calculateTerminalFee
} = require("../../utils/terminalFees");

const { toCents } = require("../../utils/money");

const {
    PAYMENT_STATUS,
    ATTEMPT_STATUS,
    ORDER_PAYMENT_STATUS
} = require("./paymentStatus");

function paymentError(message, statusCode = 409) {

    return Object.assign(
        new Error(message),
        { statusCode }
    );
}

// =====================================
// CONFIRMAR PAGAMENTO MANUAL
// =====================================

async function confirmManualPayment({

    orderId,
    storeId,
    paymentId,
    attemptId,
    employeeId,
    receivedAmountInCents

}) {

    if (
        ![
            orderId,
            storeId,
            paymentId,
            attemptId,
            employeeId
        ].every(id => mongoose.isValidObjectId(id))
    ) {
        throw paymentError(
            "Identificadores inválidos",
            400
        );
    }

    const session = await mongoose.startSession();

    let result;

    try {

        await session.withTransaction(async () => {

            // VALIDAR FUNCIONÁRIO

            const employee = await User.findOne({
                _id: employeeId,
                active: true
            }).session(session);

            const store = await Store.findOne({
                _id: storeId,
                active: true
            }).session(session);

            const hasAccess = employee && store && (

                (
                    employee.role === "owner" &&
                    store.owners.some(
                        id => id.equals(employee._id)
                    )
                ) ||

                (
                    employee.role === "employee" &&
                    String(employee.store) === String(store._id)
                )
            );

            if (!hasAccess) {

                throw paymentError(
                    "Usuário sem acesso à unidade",
                    403
                );
            }

            // BLOQUEIO FINANCEIRO DO PEDIDO

            const order = await Order.findOneAndUpdate(

                {
                    _id: orderId,
                    store: storeId,
                    channel: "store",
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
                    session
                }
            );

            if (!order) {

                throw paymentError(
                    "Pedido presencial não encontrado",
                    404
                );
            }

            // BUSCAR PAGAMENTO

            const payment = await Payment.findOne({

                _id: paymentId,
                order: order._id,
                store: order.store

            }).session(session);

            if (!payment) {

                throw paymentError(
                    "Pagamento não encontrado",
                    404
                );
            }

            // BUSCAR TENTATIVA

            const attempt = await PaymentAttempt.findOne({

                _id: attemptId,

                payment: payment._id,

                provider: "manual",

                processingMode: "manual",

                environment: "test"

            }).session(session);

            if (!attempt) {

                throw paymentError(
                    "Tentativa não encontrada",
                    404
                );
            }

            // IMPEDIR CONFIRMAÇÃO DUPLICADA

            if (
                payment.status === PAYMENT_STATUS.APPROVED &&
                String(payment.approvedAttempt) === String(attempt._id) &&
                attempt.status === ATTEMPT_STATUS.APPROVED &&
                !attempt.active
            ) {

                if (
                    payment.method === "cash" &&
                    receivedAmountInCents !== payment.receivedAmountInCents
                ) {
                    throw paymentError(
                        "Valor recebido diferente da confirmação original"
                    );
                }

                result = { order, payment, attempt };

                return;
            }

            if (
                order.status !== "pending" ||
                ![
                    ORDER_PAYMENT_STATUS.UNPAID,
                    ORDER_PAYMENT_STATUS.PARTIALLY_PAID
                ].includes(order.paymentStatus)
            ) {
                throw paymentError(
                    "Pedido indisponível para pagamento"
                );
            }

            // VALIDAR MAQUININHA

            const terminal =
                await resolvePaymentTerminal({

                    terminalId: attempt.terminal,

                    storeId: order.store,

                    method: payment.method,

                    provider: "manual",

                    session

                });

            // PREPARAR APROVAÇÃO

            const approval = prepareManualApproval({

                attempt,

                payment,

                employeeId,

                receivedAmountInCents

            });

            // CALCULAR TAXA APENAS PARA RELATÓRIOS

            const feeSnapshot =
                calculateTerminalFee({

                    terminal,

                    method: payment.method,

                    installments:
                        attempt.card?.installments ?? null,

                    amountInCents:
                        payment.amountInCents

                });

            // CONFIRMAR TENTATIVA

            attempt.status =
                ATTEMPT_STATUS.APPROVED;

            attempt.active = false;

            attempt.approvedAt =
                approval.approvedAt;

            attempt.providerStatus =
                approval.providerStatus;

            attempt.providerUpdatedAt =
                approval.providerUpdatedAt;

            attempt.lastSyncedAt =
                approval.lastSyncedAt;

            attempt.terminalSnapshot = {

                name: terminal?.name || null,

                operator: terminal?.operator || null

            };

            attempt.feeSnapshot = feeSnapshot;

            await attempt.save({ session });

            // CONFIRMAR PAGAMENTO

            payment.status =
                PAYMENT_STATUS.APPROVED;

            payment.approvedAttempt =
                attempt._id;

            payment.approvedAt =
                approval.approvedAt;

            payment.employee =
                employeeId;

            payment.receivedAmountInCents =
                approval.receivedAmountInCents;

            payment.changeInCents =
                approval.changeInCents;

            await payment.save({ session });

            // CALCULAR TOTAL FINANCEIRO

            const payments = await Payment.find({
                order: order._id
            }).session(session);

            let paidAmountInCents = 0;

            for (const item of payments) {

                if (
                    item.refundedAmountInCents > 0 ||
                    ![
                        PAYMENT_STATUS.PENDING,
                        PAYMENT_STATUS.PROCESSING,
                        PAYMENT_STATUS.APPROVED
                    ].includes(item.status)
                ) {
                    throw paymentError(
                        "Situação financeira exige verificação"
                    );
                }

                if (item.status === PAYMENT_STATUS.APPROVED) {

                    paidAmountInCents += item.amountInCents;
                }
            }

            const totalInCents = toCents(order.total);

            if (
                !Number.isSafeInteger(paidAmountInCents) ||
                paidAmountInCents > totalInCents
            ) {
                throw paymentError(
                    "Total financeiro inconsistente"
                );
            }

            // ATUALIZAR STATUS FINANCEIRO DO PEDIDO

            if (paidAmountInCents === totalInCents) {

                order.paymentStatus =
                    ORDER_PAYMENT_STATUS.PAID;

                order.paidAt = approval.approvedAt;

            } else {

                order.paymentStatus =
                    ORDER_PAYMENT_STATUS.PARTIALLY_PAID;
            }

            await order.save({ session });

            result = {

                order,

                payment,

                attempt

            };

        });

        return result;

    } finally {

        await session.endSession();
    }
}

module.exports = {

    confirmManualPayment

};


const mongoose = require("mongoose");

const Order = require("../../models/orders");
const Payment = require("../../models/payments");
const PaymentAttempt = require("../../models/paymentAttempts");

const { toCents } = require("../../utils/money");

const {
    PAYMENT_STATUS,
    ATTEMPT_STATUS,
    ORDER_PAYMENT_STATUS
} = require("./paymentStatus");

// =====================================
// ERROS
// =====================================

function syncError(message) {

    return Object.assign(
        new Error(message),
        { statusCode: 409 }
    );
}

// =====================================
// SINCRONIZAR RESULTADO DO PROVEDOR
// =====================================

// Serviço interno.
// Nunca receber providerResult diretamente do frontend.

async function applyProviderResult({

    orderId,
    storeId,
    paymentId,
    attemptId,
    providerResult

}) {

    const session = await mongoose.startSession();

    let result;

    try {

        await session.withTransaction(async () => {

            // =====================================
            // SERIALIZAR ALTERAÇÕES FINANCEIRAS
            // =====================================

            const order = await Order.findOneAndUpdate(

                {
                    _id: orderId,
                    store: storeId,
                    channel: "online",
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

                throw syncError(
                    "Pedido indisponível"
                );
            }

            // =====================================
            // BUSCAR PAGAMENTO
            // =====================================

            const payment = await Payment.findOne({

                _id: paymentId,

                order: order._id,

                store: order.store,

                method: "pix"

            }).session(session);

            if (!payment) {

                throw syncError(
                    "Pagamento não encontrado"
                );
            }

            // =====================================
            // BUSCAR TENTATIVA
            // =====================================

            const attempt = await PaymentAttempt.findOne({

                _id: attemptId,

                payment: payment._id,

                provider: "mercado_pago",

                processingMode: "integrated",

                environment: "test",

                merchantAccount:
                    process.env.MP_TEST_MERCHANT_ACCOUNT

            }).session(session);

            if (!attempt) {

                throw syncError(
                    "Tentativa não encontrada"
                );
            }

            // =====================================
            // VALIDAR IDENTIDADE DA COBRANÇA
            // =====================================

            if (

                !providerResult.providerPaymentId ||

                providerResult.externalReference !==
                    attempt.externalReference ||

                providerResult.amountInCents !==
                    attempt.amountInCents ||

                attempt.amountInCents !==
                    payment.amountInCents ||

                providerResult.currency !==
                    attempt.currency ||

                attempt.currency !==
                    payment.currency ||

                (
                    attempt.providerPaymentId &&

                    attempt.providerPaymentId !==
                        providerResult.providerPaymentId
                )

            ) {

                throw syncError(
                    "Dados do pagamento incompatíveis"
                );
            }

            // =====================================
            // VALIDAR VALOR ESTORNADO
            // =====================================

            if (
                !Number.isSafeInteger(
                    providerResult.refundedAmountInCents
                ) ||

                providerResult.refundedAmountInCents < 0 ||

                providerResult.refundedAmountInCents >
                    attempt.amountInCents
            ) {

                throw syncError(
                    "Valor estornado inválido"
                );
            }

            // =====================================
            // VALIDAR DATA DE ATUALIZAÇÃO
            // =====================================

            const incomingDate =
                new Date(providerResult.providerUpdatedAt);

            if (

                !providerResult.providerUpdatedAt ||

                !Number.isFinite(
                    incomingDate.getTime()
                )

            ) {

                throw syncError(
                    "Data de atualização inválida"
                );
            }

            // =====================================
            // IGNORAR NOTIFICAÇÕES ANTIGAS
            // =====================================

            if (

                attempt.providerUpdatedAt &&

                incomingDate <
                    attempt.providerUpdatedAt

            ) {

                result = {
                    order,
                    payment,
                    attempt
                };

                return;
            }

            // =====================================
            // VALIDAR STATUS
            // =====================================

            const supportedStatuses = [

                ATTEMPT_STATUS.PENDING,

                ATTEMPT_STATUS.PROCESSING,

                ATTEMPT_STATUS.APPROVED,

                ATTEMPT_STATUS.REJECTED,

                ATTEMPT_STATUS.CANCELLED,

                ATTEMPT_STATUS.NEEDS_REVIEW

            ];

            if (

                !supportedStatuses.includes(
                    providerResult.status
                )

            ) {

                throw syncError(
                    "Status do provedor inválido"
                );
            }

            // =====================================
            // VERIFICAR HISTÓRICO FINANCEIRO
            // =====================================

            const previouslyApproved =
                Boolean(payment.approvedAttempt);

            const conflictingApproval =

                previouslyApproved &&

                String(payment.approvedAttempt) !==
                    String(attempt._id);

            const closedAttempt = [

                ATTEMPT_STATUS.REJECTED,

                ATTEMPT_STATUS.CANCELLED

            ].includes(attempt.status);

            const conflictingTimestamp =

                attempt.providerUpdatedAt &&

                incomingDate.getTime() ===
                    attempt.providerUpdatedAt.getTime() &&

                (
                    attempt.status !==
                        providerResult.status ||

                    attempt.refundedAmountInCents !==
                        providerResult.refundedAmountInCents
                );

            // =====================================
            // PRESERVAR DADOS DA OPERADORA
            // =====================================

            attempt.providerPaymentId =
                providerResult.providerPaymentId;

            attempt.providerStatus =
                providerResult.providerStatus;

            attempt.statusDetail =
                providerResult.statusDetail;

            attempt.providerUpdatedAt =
                incomingDate;

            attempt.lastSyncedAt =
                new Date();

            // =====================================
            // PRESERVAR HISTÓRICO DE ESTORNOS
            // =====================================

            attempt.refundedAmountInCents = Math.max(

                attempt.refundedAmountInCents ?? 0,

                providerResult.refundedAmountInCents

            );

            // =====================================
            // PRESERVAR APROVAÇÃO ORIGINAL
            // =====================================

            if (

                providerResult.approvedAt &&

                !attempt.approvedAt

            ) {

                attempt.approvedAt =
                    providerResult.approvedAt;
            }

            // =====================================
            // ATUALIZAR EXPIRAÇÃO
            // =====================================

            if (providerResult.expiresAt) {

                attempt.expiresAt =
                    providerResult.expiresAt;
            }

            // =====================================
            // ATUALIZAR DADOS DO PIX
            // =====================================

            if (providerResult.pix?.qrCode) {

                attempt.pix =
                    providerResult.pix;
            }

            // =====================================
            // IDENTIFICAR INCONSISTÊNCIAS
            // =====================================

            const needsReview =

                attempt.status ===
                    ATTEMPT_STATUS.NEEDS_REVIEW ||

                payment.status ===
                    PAYMENT_STATUS.NEEDS_REVIEW ||

                order.paymentStatus ===
                    ORDER_PAYMENT_STATUS.NEEDS_REVIEW ||

                providerResult.status ===
                    ATTEMPT_STATUS.NEEDS_REVIEW ||

                attempt.refundedAmountInCents > 0 ||

                conflictingApproval ||

                conflictingTimestamp ||

                (
                    previouslyApproved &&

                    providerResult.status !==
                        ATTEMPT_STATUS.APPROVED
                ) ||

                (
                    Boolean(attempt.approvedAt) &&

                    providerResult.status !==
                        ATTEMPT_STATUS.APPROVED
                ) ||

                (
                    closedAttempt &&

                    providerResult.status !==
                        attempt.status
                ) ||

                (
                    order.status === "cancelled" &&

                    providerResult.status ===
                        ATTEMPT_STATUS.APPROVED
                );

            // =====================================
            // ENCAMINHAR PARA ANÁLISE
            // =====================================

            if (needsReview) {

                attempt.status =
                    ATTEMPT_STATUS.NEEDS_REVIEW;

                payment.status =
                    PAYMENT_STATUS.NEEDS_REVIEW;

                order.paymentStatus =
                    ORDER_PAYMENT_STATUS.NEEDS_REVIEW;

                await attempt.save({ session });

                await payment.save({ session });

                await order.save({ session });

                result = {

                    order,

                    payment,

                    attempt

                };

                return;
            }

            // =====================================
            // ATUALIZAR STATUS NORMALIZADO
            // =====================================

            attempt.status =
                providerResult.status;

            switch (providerResult.status) {

                // =============================
                // PAGAMENTO APROVADO
                // =============================

                case ATTEMPT_STATUS.APPROVED:

                    attempt.active = false;

                    attempt.approvedAt =
                        attempt.approvedAt ||
                        providerResult.approvedAt;

                    payment.status =
                        PAYMENT_STATUS.APPROVED;

                    payment.approvedAttempt =
                        attempt._id;

                    payment.approvedAt =
                        payment.approvedAt ||
                        providerResult.approvedAt;

                    break;

                // =============================
                // AGUARDANDO PAGAMENTO
                // =============================

                case ATTEMPT_STATUS.PENDING:

                case ATTEMPT_STATUS.PROCESSING:

                    attempt.active = true;

                    payment.status =
                        PAYMENT_STATUS.PROCESSING;

                    break;

                // =============================
                // PAGAMENTO REJEITADO
                // =============================

                case ATTEMPT_STATUS.REJECTED:

                    attempt.active = false;

                    payment.status =
                        PAYMENT_STATUS.REJECTED;

                    break;

                // =============================
                // PAGAMENTO CANCELADO
                // =============================

                case ATTEMPT_STATUS.CANCELLED:

                    attempt.active = false;

                    payment.status =
                        PAYMENT_STATUS.CANCELLED;

                    break;
            }

            await attempt.save({ session });

            await payment.save({ session });

            // =====================================
            // BUSCAR PAGAMENTOS DO PEDIDO
            // =====================================

            const payments = await Payment.find({

                order: order._id

            }).session(session);

            let paidAmountInCents = 0;

            let hasFinancialIssue = false;

            let latestApproval = null;

            // =====================================
            // CALCULAR TOTAL PAGO
            // =====================================

            for (const item of payments) {

                if (

                    item.refundedAmountInCents > 0 ||

                    [

                        PAYMENT_STATUS.NEEDS_REVIEW,

                        PAYMENT_STATUS.PARTIALLY_REFUNDED,

                        PAYMENT_STATUS.REFUNDED

                    ].includes(item.status)

                ) {

                    hasFinancialIssue = true;
                }

                if (
                    item.status ===
                        PAYMENT_STATUS.APPROVED
                ) {

                    paidAmountInCents +=
                        item.amountInCents;

                    if (

                        item.approvedAt &&

                        (
                            !latestApproval ||

                            item.approvedAt >
                                latestApproval
                        )

                    ) {

                        latestApproval =
                            item.approvedAt;
                    }
                }
            }

            // =====================================
            // TOTAL DO PEDIDO
            // =====================================

            const totalInCents =
                toCents(order.total);

            // =====================================
            // ATUALIZAR STATUS FINANCEIRO
            // =====================================

            if (

                hasFinancialIssue ||

                !Number.isSafeInteger(
                    paidAmountInCents
                ) ||

                paidAmountInCents >
                    totalInCents

            ) {

                order.paymentStatus =
                    ORDER_PAYMENT_STATUS.NEEDS_REVIEW;

            } else if (

                paidAmountInCents ===
                    totalInCents

            ) {

                order.paymentStatus =
                    ORDER_PAYMENT_STATUS.PAID;

                order.paidAt =
                    order.paidAt || latestApproval;

            } else if (
                paidAmountInCents > 0
            ) {

                order.paymentStatus =
                    ORDER_PAYMENT_STATUS.PARTIALLY_PAID;

            } else {

                order.paymentStatus =
                    ORDER_PAYMENT_STATUS.UNPAID;
            }

            // =====================================
            // SALVAR PEDIDO
            // =====================================

            await order.save({ session });

            // =====================================
            // RETORNO
            // =====================================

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

// =====================================
// EXPORTAR SERVIÇO
// =====================================

module.exports = {

    applyProviderResult

};

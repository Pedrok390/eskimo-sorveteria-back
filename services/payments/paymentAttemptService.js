
const mongoose = require("mongoose");
const { randomUUID } = require("node:crypto");

const Order = require("../../models/orders");
const Payment = require("../../models/payments");
const PaymentAttempt = require("../../models/paymentAttempts");

const {
    PAYMENT_STATUS,
    ATTEMPT_STATUS,
    ORDER_PAYMENT_STATUS
} = require("./paymentStatus");

const {
    getPaymentConfiguration
} = require("./paymentRegistry");

const {
    resolvePaymentTerminal,
    validateInstallments
} = require("./terminalService");

// =====================================
// ERROS
// =====================================

function attemptError(message, statusCode = 400) {

    return Object.assign(
        new Error(message),
        { statusCode }
    );
}

// =====================================
// CRIAR TENTATIVA
// =====================================

async function createPaymentAttempt({

    orderId,
    storeId,
    paymentId,
    requestId,
    provider,
    terminalId = null,
    installments = null

}) {

    if (
        !mongoose.isValidObjectId(orderId) ||
        !mongoose.isValidObjectId(storeId) ||
        !mongoose.isValidObjectId(paymentId)
    ) {
        throw attemptError(
            "Identificadores inválidos"
        );
    }

    if (
        typeof requestId !== "string" ||
        !requestId.trim() ||
        requestId.length > 128
    ) {
        throw attemptError(
            "Identificador da tentativa inválido"
        );
    }

    requestId = requestId.trim();

    const session = await mongoose.startSession();

    let attempt;

    try {

        await session.withTransaction(async () => {

            // SERIALIZAR OPERAÇÕES FINANCEIRAS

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
                    session
                }
            );

            if (!order) {
                throw attemptError(
                    "Pedido não encontrado",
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

                throw attemptError(
                    "Pagamento não encontrado",
                    404
                );
            }

            const normalizedInstallments =
                validateInstallments(
                    payment.method,
                    installments
                );

            // IDEMPOTÊNCIA

            const existingAttempt =
                await PaymentAttempt.findOne({

                    payment: payment._id,
                    requestId

                }).session(session);

            if (existingAttempt) {

                if (
                    existingAttempt.provider !== provider ||

                    String(existingAttempt.terminal || "") !==
                        String(terminalId || "") ||

                    (existingAttempt.card?.installments ?? null) !==
                        normalizedInstallments
                ) {
                    throw attemptError(
                        "Tentativa utilizada com outros dados",
                        409
                    );
                }

                attempt = existingAttempt;

                return;
            }

            // VALIDAR PEDIDO E PAGAMENTO

            if (
                order.status !== "pending" ||

                ![
                    ORDER_PAYMENT_STATUS.UNPAID,
                    ORDER_PAYMENT_STATUS.PARTIALLY_PAID
                ].includes(order.paymentStatus) ||

                payment.status !== PAYMENT_STATUS.PENDING ||

                payment.approvedAttempt ||
                payment.approvedAt
            ) {
                throw attemptError(
                    "Pagamento indisponível para nova tentativa",
                    409
                );
            }

            // VERIFICAR TENTATIVAS ATIVAS

            const activeAttempt =
                await PaymentAttempt.exists({

                    payment: payment._id,
                    active: true

                }).session(session);

            if (activeAttempt) {

                throw attemptError(
                    "Já existe uma tentativa ativa",
                    409
                );
            }

            // VALIDAR PROVEDOR

            const configuration =
                getPaymentConfiguration({

                    provider,
                    channel: order.channel,
                    method: payment.method,
                    storeId: order.store,
                    environment: order.paymentEnvironment

                });

            // VALIDAR MAQUININHA

            const terminal =
                await resolvePaymentTerminal({

                    terminalId,
                    storeId: order.store,
                    method: payment.method,
                    provider,
                    session

                });

            // IDENTIFICADORES

            const attemptId =
                new mongoose.Types.ObjectId();

            // CRIAR TENTATIVA

            const created = await PaymentAttempt.create(

                [
                    {
                        _id: attemptId,

                        payment: payment._id,

                        requestId,

                        ...configuration,

                        terminal: terminal?._id || null,

                        terminalSnapshot: {
                            name: terminal?.name || null,
                            operator: terminal?.operator || null
                        },

                        card: {
                            installments:
                                normalizedInstallments
                        },

                        externalReference:
                            `eskimo-attempt:${attemptId}`,

                        idempotencyKey:
                            randomUUID(),

                        amountInCents:
                            payment.amountInCents,

                        currency:
                            payment.currency,

                        status:
                            ATTEMPT_STATUS.CREATING,

                        expiresAt:
                            configuration.processingMode === "integrated"
                                ? new Date(Date.now() + 60 * 60 * 1000)
                                : null,

                        active: true
                    }
                ],

                { session }
            );

            attempt = created[0];

            payment.status =
                PAYMENT_STATUS.PROCESSING;

            await payment.save({ session });

        });

        return attempt;

    } finally {

        await session.endSession();
    }
}

module.exports = {
    createPaymentAttempt
};

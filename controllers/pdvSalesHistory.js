
const Order = require("../models/orders");
const Payment = require("../models/payments");
const PaymentAttempt = require("../models/paymentAttempts");

const PdvSale = require("../models/cash/pdvSales");
const CashRegister = require("../models/cash/cashRegister");
const User = require("../models/users");

const PdvSaleCancellation = require(
    "../models/cash/pdvSaleCancellations"
);

// =====================================
// CONFIGURAÇÕES
// =====================================

const TIME_ZONE = "America/Sao_Paulo";
const PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;

const dateFormatter = new Intl.DateTimeFormat(
    "en-CA",
    {
        timeZone: TIME_ZONE,
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    }
);

const ORDER_FIELDS = {
    store: 1,
    channel: 1,
    employee: 1,
    status: 1,
    paymentStatus: 1,
    paymentSchemaVersion: 1,
    paymentEnvironment: 1,
    paidAt: 1,
    createdAt: 1,

    "items.product": 1,
    "items.name": 1,
    "items.category": 1,
    "items.quantity": 1,
    "items.originalUnitPrice": 1,
    "items.unitPrice": 1,
    "items.subtotal": 1,
    "items.promotion.name": 1,

    originalSubtotal: 1,
    promotionDiscount: 1,
    subtotal: 1,

    "manualDiscount.amount": 1,
    "manualSurcharge.amount": 1,
    "serviceFee.amount": 1,

    deliveryFee: 1,
    total: 1,

    "payments.method": 1,
    "payments.amount": 1,
    "payments.receivedAmount": 1,
    "payments.change": 1,
    "payments.status": 1,

    "fiscalDocument.requested": 1,
    "fiscalDocument.includeCpf": 1,
    "fiscalDocument.issued": 1,
    "fiscalDocument.number": 1
};

// =====================================
// FUNÇÕES AUXILIARES
// =====================================

function fail(message, statusCode = 400) {
    throw Object.assign(
        new Error(message),
        { statusCode }
    );
}

function handleError(error, res) {
    if (error.statusCode) {
        return res.status(error.statusCode).json({
            message: error.message
        });
    }

    console.error(
        "[PDV HISTORY]",
        error.name,
        error.code || ""
    );

    return res.status(503).json({
        message:
            "Não foi possível consultar o histórico de vendas."
    });
}

function validId(value) {
    return typeof value === "string" &&
        /^[a-f0-9]{24}$/i.test(value);
}

function toCents(value) {
    if (
        typeof value !== "number" ||
        !Number.isFinite(value)
    ) {
        return null;
    }

    const cents = Math.round(value * 100);

    return Number.isSafeInteger(cents)
        ? cents
        : null;
}

function validCents(value) {
    return Number.isSafeInteger(value) &&
        value >= 0
        ? value
        : null;
}

function readInteger(value, fallback, max) {
    if (value === undefined) {
        return fallback;
    }

    if (
        typeof value !== "string" ||
        !/^[1-9]\d*$/.test(value)
    ) {
        fail("Paginação inválida.");
    }

    const number = Number(value);

    if (
        !Number.isSafeInteger(number) ||
        number > max
    ) {
        fail("Paginação inválida.");
    }

    return number;
}

// =====================================
// DATA LOCAL DA UNIDADE
// =====================================

function localDate(date) {
    const parts = Object.fromEntries(
        dateFormatter.formatToParts(date)
            .map(part => [
                part.type,
                part.value
            ])
    );

    return `${parts.year}-${parts.month}-${parts.day}`;
}

function validateDate(value) {
    if (
        typeof value !== "string" ||
        !/^20\d{2}-\d{2}-\d{2}$/.test(value)
    ) {
        fail("Informe uma data no formato AAAA-MM-DD.");
    }

    const date = new Date(
        `${value}T00:00:00.000Z`
    );

    if (
        !Number.isFinite(date.getTime()) ||
        date.toISOString().slice(0, 10) !== value
    ) {
        fail("Data inválida.");
    }

    return date;
}

function localDayStart(day) {
    const reference = new Date(
        `${day}T00:00:00.000Z`
    ).getTime();

    const dayInMs = 86400000;

    let low = reference - dayInMs;
    let high = reference + dayInMs;

    while (low < high) {
        const middle = Math.floor(
            (low + high) / 2
        );

        if (
            localDate(new Date(middle)) < day
        ) {
            low = middle + 1;
        } else {
            high = middle;
        }
    }

    return new Date(low);
}

function getDateRange(value) {
    const day = value === undefined
        ? localDate(new Date())
        : value;

    const utcDate = validateDate(day);

    const nextDay = new Date(
        utcDate.getTime() + 86400000
    ).toISOString().slice(0, 10);

    return {
        day,
        start: localDayStart(day),
        end: localDayStart(nextDay)
    };
}

// =====================================
// IDENTIFICAR VENDAS REGISTRADAS
// =====================================

function saleConditions(range = null) {
    const modern = {
        paymentSchemaVersion: 2,

        paidAt: range
            ? {
                $gte: range.start,
                $lt: range.end
            }
            : {
                $type: "date"
            }
    };

    const legacy = {
        paymentSchemaVersion: {
            $ne: 2
        },

        payments: {
            $elemMatch: {
                status: {
                    $in: [
                        "approved",
                        "refunded"
                    ]
                }
            }
        }
    };

    if (range) {
        legacy.createdAt = {
            $gte: range.start,
            $lt: range.end
        };
    }

    return {
        $or: [
            modern,
            legacy
        ]
    };
}

// =====================================
// BUSCAR DADOS RELACIONADOS
// =====================================

async function loadRelatedData(orders, storeId) {
    const orderIds = orders.map(
        order => order._id
    );

    const [sales, payments] = await Promise.all([

        PdvSale.find({
            store: storeId,
            order: {
                $in: orderIds
            }
        })
            .select(
                "order cashRegister cashSession employee " +
                "environment saleType status " +
                "cashReceivedInCents cashChangeInCents " +
                "cashNetInCents totalInCents"
            )
            .lean(),

        Payment.find({
            store: storeId,
            order: {
                $in: orderIds
            }
        })
            .select(
                "order method amountInCents " +
                "receivedAmountInCents changeInCents " +
                "refundedAmountInCents status " +
                "approvedAttempt approvedAt"
            )
            .sort({
                createdAt: 1,
                _id: 1
            })
            .lean()
    ]);

    const registerIds = sales
        .map(sale => sale.cashRegister)
        .filter(Boolean);

    const employeeIds = [
        ...sales.map(sale => sale.employee),
        ...orders.map(order => order.employee)
    ].filter(Boolean);

    const attemptIds = payments
        .map(payment => payment.approvedAttempt)
        .filter(Boolean);

    const [
        registers,
        employees,
        attempts
    ] = await Promise.all([

        CashRegister.find({
            _id: {
                $in: registerIds
            },
            store: storeId
        })
            .select("name code")
            .lean(),

        User.find({
            _id: {
                $in: employeeIds
            }
        })
            .select("name")
            .lean(),

        PaymentAttempt.find({
            _id: {
                $in: attemptIds
            },
            payment: {
                $in: payments.map(
                    payment => payment._id
                )
            }
        })
            .select(
                "payment terminalSnapshot " +
                "processingMode card.installments"
            )
            .lean()
    ]);

    const paymentsByOrder = new Map();

    for (const payment of payments) {
        const key = String(payment.order);

        if (!paymentsByOrder.has(key)) {
            paymentsByOrder.set(key, []);
        }

        paymentsByOrder
            .get(key)
            .push(payment);
    }

    return {
        sales: new Map(
            sales.map(sale => [
                String(sale.order),
                sale
            ])
        ),

        payments: paymentsByOrder,

        registers: new Map(
            registers.map(register => [
                String(register._id),
                register
            ])
        ),

        employees: new Map(
            employees.map(employee => [
                String(employee._id),
                employee
            ])
        ),

        attempts: new Map(
            attempts.map(attempt => [
                String(attempt._id),
                attempt
            ])
        )
    };
}

// =====================================
// SERIALIZAR PAGAMENTOS
// =====================================

function serializePayments(order, related) {
    if (order.paymentSchemaVersion === 2) {

        const payments = related.payments.get(
            String(order._id)
        ) || [];

        return payments.map(payment => {
            const candidate = related.attempts.get(
                String(payment.approvedAttempt)
            );

            const attempt =
                candidate &&
                String(candidate.payment) ===
                    String(payment._id)
                    ? candidate
                    : null;

            return {
                paymentId: String(payment._id),

                method: payment.method,

                amountInCents:
                    payment.amountInCents,

                receivedInCents:
                    payment.receivedAmountInCents ?? null,

                changeInCents:
                    payment.changeInCents ?? 0,

                refundedInCents:
                    payment.refundedAmountInCents ?? 0,

                status: payment.status,

                approvedAt:
                    payment.approvedAt || null,

                terminalName:
                    attempt?.terminalSnapshot?.name || null,

                terminalOperator:
                    attempt?.terminalSnapshot?.operator || null,

                installments:
                    attempt?.card?.installments ?? null,

                processingMode:
                    attempt?.processingMode || null
            };
        });
    }

    // Compatibilidade com pagamentos antigos.

    return (order.payments || []).map(payment => ({
        paymentId:
            payment._id
                ? String(payment._id)
                : null,

        method: payment.method,

        amountInCents:
            toCents(payment.amount),

        receivedInCents:
            toCents(payment.receivedAmount),

        changeInCents:
            toCents(payment.change),

        refundedInCents: null,

        status: payment.status,

        approvedAt: null,
        terminalName: null,
        terminalOperator: null,
        installments: null,
        processingMode: null
    }));
}

// =====================================
// CONSULTAR CANCELAMENTO
// =====================================

async function loadCancellation(
    order,
    related,
    storeId
) {
    const sale = related.sales.get(
        String(order._id)
    );

    if (
        order.status !== "cancelled" ||
        !sale
    ) {
        return null;
    }

    const record =
        await PdvSaleCancellation.findOne({
            store: storeId,

            order: order._id,

            pdvSale: sale._id,

            cashRegister: sale.cashRegister,

            cashSession: sale.cashSession
        })
            .select(
                "schemaVersion cancelledBy reason " +
                "environment refundMethod refundInCents " +
                "cashRefundInCents electronicRefundInCents " +
                "refunds returnedItems refundConfirmed " +
                "stockReturnConfirmed createdAt"
            )
            .lean();

    if (!record) {
        return null;
    }

    // Consultar somente o nome do responsável.
    // Não retornar email, senha ou dados pessoais.

    const operator = record.cancelledBy
        ? await User.findById(record.cancelledBy)
            .select("name")
            .lean()
        : null;

    const schemaVersion =
        record.schemaVersion ?? 1;

    const refundInCents =
        validCents(record.refundInCents);

    // O formato anterior registrava
    // exclusivamente devoluções em dinheiro.

    const legacyCash =
        schemaVersion === 1 &&
        record.refundMethod === "cash";

    const cashRefundInCents =
        validCents(record.cashRefundInCents) ??
        (
            legacyCash
                ? refundInCents
                : null
        );

    const electronicRefundInCents =
        validCents(record.electronicRefundInCents) ??
        (
            legacyCash
                ? 0
                : null
        );

    const returnedItems =
        Array.isArray(record.returnedItems)
            ? record.returnedItems.map(item => ({
                productId: String(item.product),

                storeProductId:
                    String(item.storeProduct),

                quantity: item.quantity
            }))
            : [];

    const refunds =
        Array.isArray(record.refunds)
            ? record.refunds.map(refund => ({
                paymentId:
                    String(refund.payment),

                method:
                    refund.method,

                amountInCents:
                    validCents(refund.amountInCents),

                processingMode:
                    refund.processingMode,

                terminalId:
                    refund.terminal
                        ? String(refund.terminal)
                        : null,

                terminalName:
                    refund.terminalSnapshot?.name ||
                    null,

                terminalOperator:
                    refund.terminalSnapshot?.operator ||
                    null,

                installments:
                    refund.installments ?? null,

                confirmed:
                    refund.confirmed === true,

                confirmedAt:
                    refund.confirmedAt || null
            }))
            : null;

    return {
        cancellationId:
            String(record._id),

        schemaVersion,

        cancelledAt:
            record.createdAt || null,

        cancelledBy: record.cancelledBy
            ? {
                _id: String(record.cancelledBy),

                name: operator?.name || null
            }
            : null,

        reason:
            record.reason || null,

        environment:
            record.environment,

        refundMethod:
            record.refundMethod,

        refundInCents,

        cashRefundInCents,

        electronicRefundInCents,

        refunds,

        returnedItems,

        returnedQuantity:
            Array.isArray(record.returnedItems)
                ? returnedItems.reduce(
                    (total, item) =>
                        total + item.quantity,
                    0
                )
                : null,

        refundConfirmed:
            record.refundConfirmed === true,

        stockReturnConfirmed:
            record.stockReturnConfirmed === true
    };
}

// =====================================
// SERIALIZAR RESUMO DA VENDA
// =====================================

function serializeSale(order, related) {
    const sale = related.sales.get(
        String(order._id)
    );

    const register = sale
        ? related.registers.get(
            String(sale.cashRegister)
        )
        : null;

    const employeeId =
        sale?.employee ||
        order.employee ||
        null;

    const employee = related.employees.get(
        String(employeeId)
    );

    const payments = serializePayments(
        order,
        related
    );

    const recordedMethods = payments
        .filter(payment =>
            [
                "approved",
                "partially_refunded",
                "refunded"
            ].includes(payment.status)
        )
        .map(payment => payment.method);

    const legacy =
        order.paymentSchemaVersion !== 2;

    const totalInCents =
        toCents(order.total);

    return {
        orderId: String(order._id),

        pdvSaleId:
            sale ? String(sale._id) : null,

        channel: order.channel,

        soldAt:
            legacy
                ? order.createdAt
                : order.paidAt,

        dateSource:
            legacy ? "createdAt" : "paidAt",

        createdAt: order.createdAt,

        environment:
            sale?.environment ||
            order.paymentEnvironment ||
            null,

        legacy,

        status: order.status,

        paymentStatus:
            order.paymentStatus || null,

        totalInCents,

        paymentMethods: [
            ...new Set(recordedMethods)
        ],

        totalQuantity:
            (order.items || []).reduce(
                (total, item) =>
                    total + item.quantity,
                0
            ),

        cashRegister: sale
            ? {
                _id: String(sale.cashRegister),

                name: register?.name || null,

                code: register?.code || null
            }
            : null,

        cashSessionId:
            sale?.cashSession
                ? String(sale.cashSession)
                : null,

        employee: employeeId
            ? {
                _id: String(employeeId),

                name: employee?.name || null
            }
            : null,

        fiscal: {
            requested: Boolean(
                order.fiscalDocument?.requested
            ),

            includeCpf: Boolean(
                order.fiscalDocument?.includeCpf
            ),

            issued: Boolean(
                order.fiscalDocument?.issued
            ),

            number:
                order.fiscalDocument?.number ||
                null
        },

        actions: {
            canViewDetails: true,

            canPrintFiscalDocument: false,

            canPrintReceipt: false,

            canCancel: false
        }
    };
}

// =====================================
// SERIALIZAR DETALHES DA VENDA
// =====================================

function serializeDetails(
    order,
    related,
    cancellation = null
) {
    const summary = serializeSale(
        order,
        related
    );

    const sale = related.sales.get(
        String(order._id)
    );

    return {
        ...summary,

        items: (order.items || []).map(item => ({
            productId:
                item.product
                    ? String(item.product)
                    : null,

            name: item.name,

            category:
                item.category || "",

            quantity: item.quantity,

            originalUnitPriceInCents:
                toCents(item.originalUnitPrice),

            unitPriceInCents:
                toCents(item.unitPrice),

            subtotalInCents:
                toCents(item.subtotal),

            promotionName:
                item.promotion?.name || null
        })),

        payments: serializePayments(
            order,
            related
        ),

        totals: {
            originalSubtotalInCents:
                toCents(order.originalSubtotal),

            promotionDiscountInCents:
                toCents(order.promotionDiscount),

            subtotalInCents:
                toCents(order.subtotal),

            manualDiscountInCents:
                toCents(
                    order.manualDiscount?.amount ?? 0
                ),

            manualSurchargeInCents:
                toCents(
                    order.manualSurcharge?.amount ?? 0
                ),

            serviceFeeInCents:
                toCents(
                    order.serviceFee?.amount ?? 0
                ),

            deliveryFeeInCents:
                toCents(order.deliveryFee ?? 0),

            totalInCents:
                toCents(order.total),

            cashReceivedInCents:
                sale?.cashReceivedInCents ?? null,

            cashChangeInCents:
                sale?.cashChangeInCents ?? null,

            cashNetInCents:
                sale?.cashNetInCents ?? null
        },

        // Dados exclusivos dos detalhes.
        // Evita consultar a auditoria de todas
        // as vendas a cada carregamento da lista.

        cancellation
    };
}

// =====================================
// HISTÓRICO DE VENDAS DO DIA
// =====================================

function buildHistorySaleTypeFilter(value = "all") {

    if (!["all", "order", "fiscal"].includes(value)) {

        fail("Tipo de venda inválido.");
    }

    const fiscalConditions = [

        { "fiscalDocument.requested": true },

        { "fiscalDocument.issued": true }
    ];

    if (value === "fiscal") {

        return {

            $or: fiscalConditions
        };
    }

    if (value === "order") {

        return {

            $nor: fiscalConditions
        };
    }

    return null;
}

async function getSalesHistory(req, res) {
    res.set("Cache-Control", "no-store");

    try {
        const range = getDateRange(
            req.query.date
        );

        const page = readInteger(
            req.query.page,
            1,
            100000
        );

        const limit = readInteger(
            req.query.limit,
            PAGE_SIZE,
            MAX_PAGE_SIZE
        );

        const filter = {
            store: req.store._id,

            ...saleConditions(range)
        };

        if (
            req.query.channel !== undefined &&
            req.query.channel !== "all"
        ) {
            if (
                !["store", "online"].includes(
                    req.query.channel
                )
            ) {
                fail("Canal de venda inválido.");
            }

            filter.channel = req.query.channel;
        }

        const saleType =
            req.query.saleType === undefined

                ? "all"

                : req.query.saleType;

        const saleTypeFilter =
            buildHistorySaleTypeFilter(saleType);

        if (saleTypeFilter) {

            filter.$and = [

                ...(filter.$and || []),

                saleTypeFilter
            ];
        }

        const [result] = await Order.aggregate([
            {
                $match: filter
            },

            {
                $project: ORDER_FIELDS
            },

            {
                $set: {
                    historyDate: {
                        $cond: [
                            {
                                $eq: [
                                    "$paymentSchemaVersion",
                                    2
                                ]
                            },
                            "$paidAt",
                            "$createdAt"
                        ]
                    }
                }
            },

            {
                $sort: {
                    historyDate: -1,
                    _id: -1
                }
            },

            {
                $facet: {
                    records: [
                        {
                            $skip: (page - 1) * limit
                        },
                        {
                            $limit: limit
                        }
                    ],

                    count: [
                        {
                            $count: "total"
                        }
                    ]
                }
            }
        ]);

        const orders =
            result?.records || [];

        const total =
            result?.count?.[0]?.total || 0;

        const related = await loadRelatedData(
            orders,
            req.store._id
        );

        return res.json({
            store: {
                _id: String(req.store._id),

                name: req.store.name
            },

            date: range.day,

            saleType,

            timeZone: TIME_ZONE,

            interval: {
                start: range.start,

                endExclusive: range.end
            },

            pagination: {
                page,

                limit,

                total,

                totalPages:
                    Math.ceil(total / limit),

                hasNext:
                    page * limit < total
            },

            sales: orders.map(order =>
                serializeSale(order, related)
            )
        });

    } catch (error) {
        return handleError(error, res);
    }
}

// =====================================
// CONSULTAR UMA VENDA ESPECÍFICA
// =====================================

const {
    buildFiscalCancellationStatus
} = require("../services/fiscal/nfceCancellationStatus");

async function getSaleHistoryDetails(req, res) {
    res.set("Cache-Control", "no-store");

    try {
        const { orderId } = req.params;

        if (!validId(orderId)) {
            fail("Identificador da venda inválido.");
        }

        const order = await Order.findOne({
            _id: orderId,

            store: req.store._id,

            ...saleConditions()
        })
            .select(ORDER_FIELDS)
            .lean();

        if (!order) {
            fail("Venda não localizada.", 404);
        }

        const related = await loadRelatedData(
            [order],
            req.store._id
        );

        const cancellation =
            await loadCancellation(
                order,
                related,
                req.store._id
            );

        const details = serializeDetails(

            order,

            related,

            cancellation
        );

        const issued =
            order.fiscalDocument?.issued;

        details.fiscal = {

            ...details.fiscal,

            issued:

                typeof issued === "boolean"

                    ? issued

                    : null
        };

        details.fiscalCancellation =
            buildFiscalCancellationStatus(

                order.fiscalDocument,

                req.currentUser?.role
            );

        return res.json({

            sale: details
        });

    } catch (error) {
        return handleError(error, res);
    }
}

// =====================================
// EXPORTAR CONTROLLERS
// =====================================

module.exports = {
    getSalesHistory,
    getSaleHistoryDetails,
    buildHistorySaleTypeFilter
};

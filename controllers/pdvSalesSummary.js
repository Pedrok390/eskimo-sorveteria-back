
const Order = require("../models/orders");
const Payment = require("../models/payments");
const User = require("../models/users");
const Store = require("../models/stores");

const PdvSaleCancellation = require(
    "../models/cash/pdvSaleCancellations"
);

// =====================================
// CONFIGURAÇÕES
// =====================================

const TIME_ZONE = "America/Sao_Paulo";

const DAY_IN_MS = 86400000;
const MAX_REPORT_DAYS = 3660;
const MAX_DAILY_GROUPS = 366;

const METHODS = [
    "cash",
    "pix",
    "credit",
    "debit",
    "voucher"
];

const CHANNELS = [
    "all",
    "store",
    "online"
];

const RECORDED_STATUSES = [
    "approved",
    "partially_refunded",
    "refunded"
];

const SUMMARY_FIELDS = [
    "totalRecords",
    "includedSales",
    "excludedSales",
    "validSales",
    "cancelledSales",
    "fullyRefundedSales",
    "grossInCents",
    "refundedInCents",
    "netInCents"
];

const PROFIT_FIELDS = [
    "knownSales",
    "missingCostSales",
    "reviewSales",
    "fullyReturnedSales",
    "knownProductRevenueInCents",
    "knownCostInCents",
    "knownQuantity"
];

const dateFormatter = new Intl.DateTimeFormat(
    "en-CA",
    {
        timeZone: TIME_ZONE,
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    }
);

// =====================================
// FUNÇÕES AUXILIARES
// =====================================

function fail(message, statusCode = 400) {
    throw Object.assign(
        new Error(message),
        { statusCode }
    );
}

function validAmount(value) {
    return (
        Number.isSafeInteger(value) &&
        value >= 0
    );
}

function validId(value) {
    return /^[a-f0-9]{24}$/i.test(
        String(value || "")
    );
}

function toCents(value) {
    if (
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        value < 0
    ) {
        return null;
    }

    const cents = Math.round(value * 100);

    return Number.isSafeInteger(cents)
        ? cents
        : null;
}

function exactCents(value) {
    const cents = toCents(value);

    if (
        cents === null ||
        Math.abs(value * 100 - cents) > 0.000001
    ) {
        return null;
    }

    return cents;
}

function addAmounts(first, second) {
    const result = first + second;

    if (!validAmount(result)) {
        fail(
            "Limite de cálculo financeiro excedido.",
            503
        );
    }

    return result;
}

function calculateMargin(revenue, profit) {
    return revenue > 0
        ? Number(
            ((profit / revenue) * 100).toFixed(2)
        )
        : null;
}

function calculatePercentage(value, total) {
    return total > 0
        ? Number(
            ((value / total) * 100).toFixed(2)
        )
        : null;
}

function readChannel(value) {
    const channel = value ?? "all";

    if (!CHANNELS.includes(channel)) {
        fail("Canal de venda inválido.");
    }

    return channel;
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
        fail(
            "Informe uma data no formato AAAA-MM-DD."
        );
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

    let low = reference - DAY_IN_MS;
    let high = reference + DAY_IN_MS;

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

function nextDay(day) {
    return new Date(
        new Date(
            `${day}T00:00:00.000Z`
        ).getTime() + DAY_IN_MS
    ).toISOString().slice(0, 10);
}

// =====================================
// INTERVALO DIÁRIO
// =====================================

function getDateRange(value) {
    const day = value === undefined
        ? localDate(new Date())
        : value;

    validateDate(day);

    return {
        day,
        start: localDayStart(day),
        end: localDayStart(nextDay(day))
    };
}

// =====================================
// INTERVALO GERENCIAL
// =====================================

function getReportRange(query) {
    let startDate;
    let endDate;
    let year = null;

    if (query.year !== undefined) {
        if (
            typeof query.year !== "string" ||
            !/^20\d{2}$/.test(query.year) ||
            query.startDate !== undefined ||
            query.endDate !== undefined
        ) {
            fail("Ano do relatório inválido.");
        }

        year = Number(query.year);

        startDate = `${year}-01-01`;
        endDate = `${year}-12-31`;

    } else {
        startDate = query.startDate;
        endDate = query.endDate;
    }

    const first = validateDate(startDate);
    const last = validateDate(endDate);

    if (first.getTime() > last.getTime()) {
        fail(
            "A data inicial não pode ser posterior à data final."
        );
    }

    const days =
        (last.getTime() - first.getTime()) /
        DAY_IN_MS + 1;

    if (days > MAX_REPORT_DAYS) {
        fail(
            "O período máximo do relatório é de 3660 dias."
        );
    }

    const groupBy =
        query.groupBy ?? "month";

    if (!["day", "month"].includes(groupBy)) {
        fail("Agrupamento inválido.");
    }

    if (
        groupBy === "day" &&
        days > MAX_DAILY_GROUPS
    ) {
        fail(
            "Utilize o agrupamento mensal para períodos superiores a 366 dias."
        );
    }

    return {
        year,
        startDate,
        endDate,
        days,
        groupBy,

        start:
            localDayStart(startDate),

        end:
            localDayStart(nextDay(endDate))
    };
}

// =====================================
// PERMISSÃO GERENCIAL
// =====================================

async function verifyOwnerAccess(req) {
    const userId = req.currentUser?._id;
    const storeId = req.store?._id;

    if (
        !validId(userId) ||
        !validId(storeId) ||
        req.currentUser?.role !== "owner"
    ) {
        fail(
            "Relatório disponível somente ao proprietário.",
            403
        );
    }

    const [owner, store] = await Promise.all([
        User.exists({
            _id: userId,
            role: "owner",
            active: true
        }),

        Store.exists({
            _id: storeId,
            active: true,
            owners: userId
        })
    ]);

    if (!owner || !store) {
        fail(
            "Usuário sem autorização gerencial nesta unidade.",
            403
        );
    }
}

// =====================================
// FILTRO DE VENDAS
// =====================================

function buildFilter(storeId, range, channel) {
    const filter = {
        store: storeId,

        $or: [
            {
                paymentSchemaVersion: 2,

                paidAt: {
                    $gte: range.start,
                    $lt: range.end
                }
            },
            {
                paymentSchemaVersion: {
                    $ne: 2
                },

                createdAt: {
                    $gte: range.start,
                    $lt: range.end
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
            }
        ]
    };

    if (channel !== "all") {
        filter.channel = channel;
    }

    return filter;
}

// =====================================
// ESTRUTURA DO RESUMO FINANCEIRO
// =====================================

function createSummary() {
    return {
        totalRecords: 0,
        includedSales: 0,
        excludedSales: 0,
        validSales: 0,
        cancelledSales: 0,
        fullyRefundedSales: 0,

        grossInCents: 0,
        refundedInCents: 0,
        netInCents: 0,

        averageTicketInCents: null,

        excludedReasons: {
            legacy: 0,
            environment: 0,
            financialReview: 0,
            inconsistent: 0
        },

        paymentMethods: METHODS.map(method => ({
            method,
            paymentCount: 0,
            grossInCents: 0,
            refundedInCents: 0,
            netInCents: 0
        }))
    };
}

// =====================================
// ESTRUTURA GERENCIAL
// =====================================

function createReportSummary() {
    return {
        ...createSummary(),

        profitability: {
            knownSales: 0,
            missingCostSales: 0,
            reviewSales: 0,
            fullyReturnedSales: 0,

            knownProductRevenueInCents: 0,
            knownCostInCents: 0,
            knownGrossProfitInCents: 0,
            knownQuantity: 0,

            knownGrossMarginPercent: null,
            coveragePercent: null,
            complete: false,

            productRevenueInCents: null,
            costOfGoodsSoldInCents: null,
            grossProfitInCents: null,
            grossMarginPercent: null,
            quantitySold: null
        }
    };
}

function invalidSale(reason) {
    return {
        valid: false,
        reason
    };
}

// =====================================
// VALIDAR REGISTROS FINANCEIROS
// =====================================

function validateSale(order, storeId) {
    if (order.paymentSchemaVersion !== 2) {
        return invalidSale("legacy");
    }

    if (order.paymentEnvironment !== "test") {
        return invalidSale("environment");
    }

    if (
        ![
            "paid",
            "partially_refunded",
            "refunded"
        ].includes(order.paymentStatus)
    ) {
        return invalidSale("financialReview");
    }

    const expectedTotal =
        toCents(order.total);

    if (
        !validAmount(expectedTotal) ||
        expectedTotal === 0
    ) {
        return invalidSale("inconsistent");
    }

    const payments = Array.isArray(
        order.financialPayments
    )
        ? order.financialPayments
        : [];

    if (!payments.length) {
        return invalidSale("inconsistent");
    }

    let grossInCents = 0;
    let refundedInCents = 0;

    const recordedPayments = [];

    for (const payment of payments) {
        if (
            String(payment.store) !==
                String(storeId)
        ) {
            return invalidSale("inconsistent");
        }

        if (
            [
                "pending",
                "processing",
                "needs_review"
            ].includes(payment.status)
        ) {
            return invalidSale("financialReview");
        }

        if (
            [
                "rejected",
                "cancelled"
            ].includes(payment.status)
        ) {
            if (
                payment.approvedAt ||
                payment.approvedAttempt ||
                payment.refundedAmountInCents !== 0
            ) {
                return invalidSale("inconsistent");
            }

            continue;
        }

        if (
            !RECORDED_STATUSES.includes(payment.status) ||
            !METHODS.includes(payment.method) ||
            payment.currency !== "BRL" ||
            !payment.approvedAttempt ||
            !payment.approvedAt
        ) {
            return invalidSale("inconsistent");
        }

        const amount =
            payment.amountInCents;

        const refunded =
            payment.refundedAmountInCents;

        if (
            !validAmount(amount) ||
            amount === 0 ||
            !validAmount(refunded) ||
            refunded > amount
        ) {
            return invalidSale("inconsistent");
        }

        if (
            (
                payment.status === "approved" &&
                refunded !== 0
            ) ||
            (
                payment.status === "partially_refunded" &&
                (
                    refunded === 0 ||
                    refunded >= amount
                )
            ) ||
            (
                payment.status === "refunded" &&
                refunded !== amount
            )
        ) {
            return invalidSale("inconsistent");
        }

        grossInCents = addAmounts(
            grossInCents,
            amount
        );

        refundedInCents = addAmounts(
            refundedInCents,
            refunded
        );

        recordedPayments.push({
            method: payment.method,

            amountInCents: amount,

            refundedInCents: refunded
        });
    }

    if (
        !recordedPayments.length ||
        grossInCents !== expectedTotal
    ) {
        return invalidSale("inconsistent");
    }

    const netInCents =
        grossInCents - refundedInCents;

    if (
        (
            order.paymentStatus === "paid" &&
            refundedInCents !== 0
        ) ||
        (
            order.paymentStatus === "partially_refunded" &&
            (
                refundedInCents === 0 ||
                netInCents <= 0
            )
        ) ||
        (
            order.paymentStatus === "refunded" &&
            netInCents !== 0
        )
    ) {
        return invalidSale("inconsistent");
    }

    if (
        order.status === "cancelled" &&
        netInCents !== 0
    ) {
        return invalidSale("financialReview");
    }

    return {
        valid: true,
        grossInCents,
        refundedInCents,
        netInCents,
        payments: recordedPayments
    };
}

// =====================================
// ACUMULAR INDICADORES FINANCEIROS
// =====================================

function accumulateSale(summary, order, result) {
    summary.totalRecords += 1;

    if (!result.valid) {
        summary.excludedSales += 1;
        summary.excludedReasons[result.reason] += 1;

        return;
    }

    summary.includedSales += 1;

    if (order.status === "cancelled") {
        summary.cancelledSales += 1;
    }

    if (result.netInCents === 0) {
        summary.fullyRefundedSales += 1;
    }

    if (
        order.status !== "cancelled" &&
        result.netInCents > 0
    ) {
        summary.validSales += 1;
    }

    summary.grossInCents = addAmounts(
        summary.grossInCents,
        result.grossInCents
    );

    summary.refundedInCents = addAmounts(
        summary.refundedInCents,
        result.refundedInCents
    );

    summary.netInCents = addAmounts(
        summary.netInCents,
        result.netInCents
    );

    for (const payment of result.payments) {
        const method =
            summary.paymentMethods.find(
                item => item.method === payment.method
            );

        method.paymentCount += 1;

        method.grossInCents = addAmounts(
            method.grossInCents,
            payment.amountInCents
        );

        method.refundedInCents = addAmounts(
            method.refundedInCents,
            payment.refundedInCents
        );

        method.netInCents =
            method.grossInCents -
            method.refundedInCents;
    }
}

// =====================================
// QUANTIDADES DEVOLVIDAS
// =====================================

function buildQuantityMap(items) {
    if (
        !Array.isArray(items) ||
        !items.length
    ) {
        return null;
    }

    const result = new Map();

    for (const item of items) {
        if (
            !validId(item?.product) ||
            !validId(item.storeProduct) ||
            !Number.isSafeInteger(item.quantity) ||
            item.quantity <= 0
        ) {
            return null;
        }

        const key =
            `${item.product}:${item.storeProduct}`;

        const quantity =
            (result.get(key) || 0) +
            item.quantity;

        if (!Number.isSafeInteger(quantity)) {
            return null;
        }

        result.set(key, quantity);
    }

    return result;
}

// =====================================
// DEVOLUÇÃO INTEGRAL CONFIRMADA
// =====================================

function hasConfirmedFullReturn(order, financial) {
    if (
        order.channel !== "store" ||
        order.status !== "cancelled" ||
        financial.netInCents !== 0 ||
        order.paymentStatus !== "refunded"
    ) {
        return false;
    }

    const records =
        order.cancellationRecords;

    if (
        !Array.isArray(records) ||
        records.length !== 1
    ) {
        return false;
    }

    const cancellation = records[0];

    if (
        String(cancellation.store) !==
            String(order.store) ||

        String(cancellation.order) !==
            String(order._id) ||

        cancellation.environment !== "test" ||

        cancellation.refundConfirmed !== true ||

        cancellation.stockReturnConfirmed !== true ||

        cancellation.refundInCents !==
            financial.grossInCents
    ) {
        return false;
    }

    const sold =
        buildQuantityMap(order.items);

    const returned =
        buildQuantityMap(
            cancellation.returnedItems
        );

    if (
        !sold ||
        !returned ||
        sold.size !== returned.size
    ) {
        return false;
    }

    for (const [key, quantity] of sold) {
        if (returned.get(key) !== quantity) {
            return false;
        }
    }

    return true;
}

// =====================================
// VALIDAR MERCADORIAS DA VENDA
// =====================================

// A receita das mercadorias não inclui
// taxa de serviço ou taxa de entrega.
//
// Esta função é compartilhada pelos
// indicadores de lucro e pelos rankings.

function readMerchandise(order, financial) {
    if (
        order.stockReservation?.status !== "consumed" ||
        !Array.isArray(order.items) ||
        !order.items.length
    ) {
        return null;
    }

    const subtotal =
        exactCents(order.subtotal);

    const adjustedSubtotal =
        exactCents(order.adjustedSubtotal);

    const manualDiscount =
        exactCents(
            order.manualDiscount?.amount ?? 0
        );

    const manualSurcharge =
        exactCents(
            order.manualSurcharge?.amount ?? 0
        );

    const serviceFee =
        exactCents(
            order.serviceFee?.amount ?? 0
        );

    const deliveryFee =
        exactCents(order.deliveryFee ?? 0);

    if (
        ![
            subtotal,
            adjustedSubtotal,
            manualDiscount,
            manualSurcharge,
            serviceFee,
            deliveryFee
        ].every(validAmount)
    ) {
        return null;
    }

    if (
        manualDiscount > subtotal ||

        subtotal - manualDiscount + manualSurcharge !==
            adjustedSubtotal ||

        adjustedSubtotal + serviceFee + deliveryFee !==
            financial.grossInCents
    ) {
        return null;
    }

    let itemsSubtotal = 0;
    let totalQuantity = 0;

    const items = [];

    for (const item of order.items) {
        const quantity =
            item.quantity;

        const unitPrice =
            exactCents(item.unitPrice);

        const itemSubtotal =
            exactCents(item.subtotal);

        if (
            !Number.isSafeInteger(quantity) ||
            quantity <= 0 ||
            !validAmount(unitPrice) ||
            !validAmount(itemSubtotal) ||

            unitPrice * quantity !==
                itemSubtotal
        ) {
            return null;
        }

        itemsSubtotal = addAmounts(
            itemsSubtotal,
            itemSubtotal
        );

        totalQuantity = addAmounts(
            totalQuantity,
            quantity
        );

        const unitCost =
            item.unitCostInCents;

        const missingCost =
            unitCost === undefined ||
            unitCost === null;

        const invalidCost =
            !missingCost &&
            (
                !validAmount(unitCost) ||
                !validAmount(unitCost * quantity)
            );

        items.push({
            productId:
                item.product
                    ? String(item.product)
                    : null,

            storeProductId:
                item.storeProduct
                    ? String(item.storeProduct)
                    : null,

            name:
                typeof item.name === "string"
                    ? item.name.trim()
                    : "",

            category:
                typeof item.category === "string" &&
                item.category.trim()
                    ? item.category.trim()
                    : "Sem categoria",

            quantity,

            subtotalInCents:
                itemSubtotal,

            unitCostInCents:
                missingCost || invalidCost
                    ? null
                    : unitCost,

            missingCost,
            invalidCost
        });
    }

    if (itemsSubtotal !== subtotal) {
        return null;
    }

    return {
        items,
        subtotal,
        adjustedSubtotal,
        manualDiscount,
        manualSurcharge,
        serviceFee,
        deliveryFee,
        totalQuantity
    };
}

// =====================================
// CALCULAR LUCRATIVIDADE
// =====================================

function calculateProfitability(
    order,
    financial,
    merchandise,
    fullyReturned
) {
    if (!financial.valid) {
        return null;
    }

    if (fullyReturned) {
        return {
            status: "known",
            fullyReturned: true,
            productRevenueInCents: 0,
            costInCents: 0,
            quantity: 0
        };
    }

    if (
        financial.refundedInCents > 0 ||
        !merchandise
    ) {
        return {
            status: "review"
        };
    }

    let totalCost = 0;
    let missingCost = false;

    for (const item of merchandise.items) {
        if (item.invalidCost) {
            return {
                status: "review"
            };
        }

        if (item.missingCost) {
            missingCost = true;
            continue;
        }

        totalCost = addAmounts(
            totalCost,

            item.unitCostInCents *
            item.quantity
        );
    }

    if (missingCost) {
        return {
            status: "missing_cost"
        };
    }

    return {
        status: "known",

        fullyReturned: false,

        productRevenueInCents:
            merchandise.adjustedSubtotal,

        costInCents:
            totalCost,

        quantity:
            merchandise.totalQuantity
    };
}

// =====================================
// ACUMULAR LUCRATIVIDADE
// =====================================

function accumulateProfitability(summary, result) {
    if (!result) return;

    const profit =
        summary.profitability;

    if (result.status === "missing_cost") {
        profit.missingCostSales += 1;
        return;
    }

    if (result.status !== "known") {
        profit.reviewSales += 1;
        return;
    }

    profit.knownSales += 1;

    if (result.fullyReturned) {
        profit.fullyReturnedSales += 1;
    }

    profit.knownProductRevenueInCents =
        addAmounts(
            profit.knownProductRevenueInCents,
            result.productRevenueInCents
        );

    profit.knownCostInCents =
        addAmounts(
            profit.knownCostInCents,
            result.costInCents
        );

    profit.knownQuantity =
        addAmounts(
            profit.knownQuantity,
            result.quantity
        );
}

// =====================================
// DISTRIBUIR RECEITA ENTRE OS PRODUTOS
// =====================================

// Distribuição proporcional em centavos.
//
// Utiliza BigInt apenas internamente
// para evitar imprecisão nas multiplicações.
//
// O maior resto recebe os centavos
// restantes até que a soma seja exata.

function distributeAmount(total, weights) {
    if (
        !validAmount(total) ||
        !Array.isArray(weights) ||
        !weights.length ||
        !weights.every(validAmount)
    ) {
        return null;
    }

    const weightSum = weights.reduce(
        (sum, value) =>
            sum + BigInt(value),

        0n
    );

    if (weightSum === 0n) {
        return total === 0
            ? weights.map(() => 0)
            : null;
    }

    const totalBigInt =
        BigInt(total);

    const parts = weights.map((weight, index) => {
        const numerator =
            totalBigInt * BigInt(weight);

        return {
            index,

            amount:
                Number(numerator / weightSum),

            remainder:
                numerator % weightSum
        };
    });

    let distributed = parts.reduce(
        (sum, part) =>
            addAmounts(sum, part.amount),

        0
    );

    let remaining =
        total - distributed;

    const ordered = [...parts].sort((a, b) => {
        if (a.remainder === b.remainder) {
            return a.index - b.index;
        }

        return a.remainder > b.remainder
            ? -1
            : 1;
    });

    if (
        remaining < 0 ||
        remaining >= parts.length
    ) {
        return null;
    }

    for (let index = 0; index < remaining; index++) {
        ordered[index].amount += 1;
    }

    const amounts = parts.map(
        part => part.amount
    );

    const confirmedTotal =
        amounts.reduce(
            (sum, amount) =>
                addAmounts(sum, amount),

            0
        );

    return confirmedTotal === total
        ? amounts
        : null;
}

// =====================================
// ESTRUTURA DOS RANKINGS
// =====================================

function createRankingRow() {
    return {
        quantity: 0,

        revenueInCents: 0,

        knownCostInCents: 0,

        knownRevenueInCents: 0,

        knownCostQuantity: 0,

        missingCostQuantity: 0,

        knownGrossProfitInCents: 0,

        costInCents: null,

        grossProfitInCents: null,

        grossMarginPercent: null,

        costCoveragePercent: null,

        revenueSharePercent: null,

        complete: false
    };
}

function createRanking() {
    return {
        products: new Map(),
        categories: new Map(),

        totals: createRankingRow(),

        rankedSales: 0,

        fullyReturnedSales: 0,

        reviewSales: 0,

        financialExcludedSales: 0
    };
}

// =====================================
// IDENTIFICAR DATA DA VENDA
// =====================================

function getSoldAt(order) {
    const value =
        order.paymentSchemaVersion === 2
            ? order.paidAt
            : order.createdAt;

    if (!value) {
        fail(
            "Data de venda inconsistente.",
            503
        );
    }

    const date = new Date(value);

    if (!Number.isFinite(date.getTime())) {
        fail(
            "Data de venda inconsistente.",
            503
        );
    }

    return date;
}

// =====================================
// PREPARAR ITENS PARA O RANKING
// =====================================

function buildRankingItems(merchandise) {
    if (!merchandise) {
        return null;
    }

    if (
        merchandise.items.some(item =>
            !validId(item.productId)
        )
    ) {
        return null;
    }

    // Distribuir a receita ajustada
    // proporcionalmente ao subtotal dos itens.
    //
    // Se todos os itens tiverem valor zero,
    // distribuir eventual acréscimo pela quantidade.

    const weights =
        merchandise.subtotal > 0

            ? merchandise.items.map(
                item => item.subtotalInCents
            )

            : merchandise.items.map(
                item => item.quantity
            );

    const amounts = distributeAmount(
        merchandise.adjustedSubtotal,
        weights
    );

    if (!amounts) {
        return null;
    }

    return merchandise.items.map((item, index) => ({
        ...item,

        revenueInCents:
            amounts[index],

        costInCents:
            item.unitCostInCents === null
                ? null
                : item.unitCostInCents *
                    item.quantity
    }));
}

// =====================================
// ACUMULAR DADOS DO ITEM
// =====================================

function accumulateRankingRow(row, item) {
    row.quantity = addAmounts(
        row.quantity,
        item.quantity
    );

    row.revenueInCents = addAmounts(
        row.revenueInCents,
        item.revenueInCents
    );

    if (item.costInCents === null) {
        row.missingCostQuantity =
            addAmounts(
                row.missingCostQuantity,
                item.quantity
            );

        return;
    }

    row.knownCostQuantity =
        addAmounts(
            row.knownCostQuantity,
            item.quantity
        );

    row.knownCostInCents =
        addAmounts(
            row.knownCostInCents,
            item.costInCents
        );

    row.knownRevenueInCents =
        addAmounts(
            row.knownRevenueInCents,
            item.revenueInCents
        );
}

// =====================================
// ACUMULAR PRODUTOS E CATEGORIAS
// =====================================

function accumulateRanking(
    ranking,
    order,
    financial,
    merchandise,
    fullyReturned
) {
    if (!financial.valid) {
        ranking.financialExcludedSales += 1;
        return;
    }

    // Cancelamentos com devolução integral
    // não entram na quantidade líquida vendida.

    if (fullyReturned) {
        ranking.fullyReturnedSales += 1;
        return;
    }

    // Não atribuir estornos a produtos
    // específicos sem informação suficiente.

    if (
        financial.refundedInCents > 0 ||
        !merchandise
    ) {
        ranking.reviewSales += 1;
        return;
    }

    const items =
        buildRankingItems(merchandise);

    if (!items) {
        ranking.reviewSales += 1;
        return;
    }

    ranking.rankedSales += 1;

    const soldAt =
        getSoldAt(order).getTime();

    const orderId =
        String(order._id);

    for (const item of items) {

        // =================================
        // AGRUPAR PELO ID DO PRODUTO
        // =================================

        let product =
            ranking.products.get(
                item.productId
            );

        if (!product) {
            product = {
                ...createRankingRow(),

                productId:
                    item.productId,

                name:
                    item.name ||
                    "Produto sem identificação",

                category:
                    item.category,

                latestSoldAt:
                    soldAt,

                latestOrderId:
                    orderId
            };

            ranking.products.set(
                item.productId,
                product
            );

        } else if (
            soldAt > product.latestSoldAt ||
            (
                soldAt === product.latestSoldAt &&
                orderId > product.latestOrderId
            )
        ) {
            // Utilizar o nome registrado
            // na venda mais recente.

            product.name =
                item.name ||
                "Produto sem identificação";

            product.category =
                item.category;

            product.latestSoldAt =
                soldAt;

            product.latestOrderId =
                orderId;
        }

        // =================================
        // AGRUPAR PELA CATEGORIA HISTÓRICA
        // =================================

        let category =
            ranking.categories.get(
                item.category
            );

        if (!category) {
            category = {
                ...createRankingRow(),

                category:
                    item.category,

                productIds:
                    new Set()
            };

            ranking.categories.set(
                item.category,
                category
            );
        }

        category.productIds.add(
            item.productId
        );

        accumulateRankingRow(
            product,
            item
        );

        accumulateRankingRow(
            category,
            item
        );

        accumulateRankingRow(
            ranking.totals,
            item
        );
    }
}

// =====================================
// FINALIZAR ITEM DO RANKING
// =====================================

function finalizeRankingRow(row, totalRevenue) {
    if (
        row.knownCostQuantity +
            row.missingCostQuantity !==
            row.quantity ||

        row.knownRevenueInCents >
            row.revenueInCents
    ) {
        fail(
            "Indicadores dos produtos inconsistentes.",
            503
        );
    }

    row.knownGrossProfitInCents =
        row.knownRevenueInCents -
        row.knownCostInCents;

    row.costCoveragePercent =
        calculatePercentage(
            row.knownCostQuantity,
            row.quantity
        );

    row.revenueSharePercent =
        calculatePercentage(
            row.revenueInCents,
            totalRevenue
        );

    // A completude da linha diz respeito
    // aos itens incluídos no ranking.

    row.complete =
        row.missingCostQuantity === 0;

    if (row.complete) {
        row.costInCents =
            row.knownCostInCents;

        row.grossProfitInCents =
            row.revenueInCents -
            row.costInCents;

        row.grossMarginPercent =
            calculateMargin(
                row.revenueInCents,
                row.grossProfitInCents
            );
    }

    return row;
}

// =====================================
// CONCILIAR TOTAIS DO RANKING
// =====================================

function validateRankingTotals(rows, totals) {
    const fields = [
        "quantity",
        "revenueInCents",
        "knownCostInCents",
        "knownRevenueInCents",
        "knownCostQuantity",
        "missingCostQuantity"
    ];

    for (const field of fields) {
        const sum = rows.reduce(
            (total, row) =>
                addAmounts(total, row[field]),

            0
        );

        if (sum !== totals[field]) {
            fail(
                "Os totais dos produtos não foram conciliados.",
                503
            );
        }
    }
}

// =====================================
// FINALIZAR RANKINGS
// =====================================

function finalizeRanking(ranking, summary) {
    const totalRevenue =
        ranking.totals.revenueInCents;

    const products =
        [...ranking.products.values()]
            .map(product => {
                const {
                    latestSoldAt,
                    latestOrderId,
                    ...row
                } = product;

                return finalizeRankingRow(
                    row,
                    totalRevenue
                );
            })
            .sort((a, b) =>
                b.quantity - a.quantity ||
                b.revenueInCents - a.revenueInCents ||
                a.name.localeCompare(b.name, "pt-BR") ||
                a.productId.localeCompare(b.productId)
            );

    const categories =
        [...ranking.categories.values()]
            .map(category => {
                const {
                    productIds,
                    ...row
                } = category;

                return finalizeRankingRow(
                    {
                        ...row,

                        productCount:
                            productIds.size
                    },

                    totalRevenue
                );
            })
            .sort((a, b) =>
                b.quantity - a.quantity ||
                b.revenueInCents - a.revenueInCents ||
                a.category.localeCompare(
                    b.category,
                    "pt-BR"
                )
            );

    const totals =
        finalizeRankingRow(
            ranking.totals,
            totalRevenue
        );

    validateRankingTotals(
        products,
        totals
    );

    validateRankingTotals(
        categories,
        totals
    );

    if (
        ranking.rankedSales +
            ranking.fullyReturnedSales +
            ranking.reviewSales !==
            summary.includedSales ||

        ranking.financialExcludedSales !==
            summary.excludedSales
    ) {
        fail(
            "Os registros do ranking não foram conciliados.",
            503
        );
    }

    const salesComplete =
        ranking.reviewSales === 0 &&
        ranking.financialExcludedSales === 0;

    const complete =
        salesComplete &&
        totals.complete;

    // Quando a lucratividade consolidada
    // estiver completa, os rankings também
    // devem conciliar com esses indicadores.

    if (
        summary.profitability.complete &&
        salesComplete
    ) {
        if (
            totals.quantity !==
                summary.profitability.quantitySold ||

            totals.revenueInCents !==
                summary.profitability.productRevenueInCents ||

            totals.costInCents !==
                summary.profitability.costOfGoodsSoldInCents
        ) {
            fail(
                "A lucratividade dos produtos não foi conciliada.",
                503
            );
        }
    }

    return {
        basis:
            "historical_items_adjusted_revenue",

        rankedSales:
            ranking.rankedSales,

        fullyReturnedSales:
            ranking.fullyReturnedSales,

        reviewSales:
            ranking.reviewSales,

        financialExcludedSales:
            ranking.financialExcludedSales,

        productCount:
            products.length,

        categoryCount:
            categories.length,

        salesComplete,
        complete,

        totals,
        products,
        categories
    };
}

// =====================================
// FINALIZAR RESUMO FINANCEIRO
// =====================================

function finalizeSummary(summary) {
    summary.averageTicketInCents =
        summary.validSales > 0

            ? Math.round(
                summary.netInCents /
                summary.validSales
            )

            : null;

    const totals =
        summary.paymentMethods.reduce(
            (result, method) => ({
                gross: addAmounts(
                    result.gross,
                    method.grossInCents
                ),

                refunded: addAmounts(
                    result.refunded,
                    method.refundedInCents
                ),

                net: addAmounts(
                    result.net,
                    method.netInCents
                )
            }),

            {
                gross: 0,
                refunded: 0,
                net: 0
            }
        );

    if (
        totals.gross !== summary.grossInCents ||

        totals.refunded !== summary.refundedInCents ||

        totals.net !== summary.netInCents ||

        summary.grossInCents -
            summary.refundedInCents !==
            summary.netInCents ||

        summary.includedSales +
            summary.excludedSales !==
            summary.totalRecords
    ) {
        fail(
            "Os indicadores financeiros não puderam ser conciliados.",
            503
        );
    }

    return summary;
}

// =====================================
// FINALIZAR LUCRATIVIDADE
// =====================================

function finalizeReportSummary(summary) {
    finalizeSummary(summary);

    const profit =
        summary.profitability;

    if (
        profit.knownSales +
            profit.missingCostSales +
            profit.reviewSales !==
            summary.includedSales
    ) {
        fail(
            "Os indicadores de lucratividade não puderam ser conciliados.",
            503
        );
    }

    profit.knownGrossProfitInCents =
        profit.knownProductRevenueInCents -
        profit.knownCostInCents;

    profit.knownGrossMarginPercent =
        calculateMargin(
            profit.knownProductRevenueInCents,
            profit.knownGrossProfitInCents
        );

    profit.coveragePercent =
        calculatePercentage(
            profit.knownSales,
            summary.includedSales
        );

    profit.complete =
        summary.excludedSales === 0 &&
        profit.missingCostSales === 0 &&
        profit.reviewSales === 0 &&
        profit.knownSales === summary.includedSales;

    if (profit.complete) {
        profit.productRevenueInCents =
            profit.knownProductRevenueInCents;

        profit.costOfGoodsSoldInCents =
            profit.knownCostInCents;

        profit.grossProfitInCents =
            profit.knownGrossProfitInCents;

        profit.grossMarginPercent =
            profit.knownGrossMarginPercent;

        profit.quantitySold =
            profit.knownQuantity;
    }

    return summary;
}

// =====================================
// AGRUPAMENTOS DO RELATÓRIO
// =====================================

function createPeriods(range) {
    const periods = new Map();

    let current =
        range.startDate;

    while (current <= range.endDate) {
        const key =
            range.groupBy === "month"
                ? current.slice(0, 7)
                : current;

        if (!periods.has(key)) {
            periods.set(
                key,
                createReportSummary()
            );
        }

        current = nextDay(current);
    }

    return periods;
}

// =====================================
// ANÁLISE DE MOVIMENTO
// =====================================

const ACTIVITY_WEEKDAYS = [
    {
        weekday: 1,
        name: "Segunda-feira"
    },
    {
        weekday: 2,
        name: "Terça-feira"
    },
    {
        weekday: 3,
        name: "Quarta-feira"
    },
    {
        weekday: 4,
        name: "Quinta-feira"
    },
    {
        weekday: 5,
        name: "Sexta-feira"
    },
    {
        weekday: 6,
        name: "Sábado"
    },
    {
        weekday: 7,
        name: "Domingo"
    }
];

const activityHourFormatter =
    new Intl.DateTimeFormat(
        "en-GB",
        {
            timeZone: TIME_ZONE,
            hour: "2-digit",
            hourCycle: "h23"
        }
    );

// =====================================
// IDENTIFICAR DIA DA SEMANA
// =====================================

function getActivityWeekday(day) {
    const date = new Date(
        `${day}T00:00:00.000Z`
    );

    const weekday =
        date.getUTCDay();

    if (!Number.isInteger(weekday)) {
        fail(
            "Dia da semana inconsistente.",
            503
        );
    }

    // Segunda-feira = 1
    // Domingo = 7

    return weekday === 0
        ? 7
        : weekday;
}

// =====================================
// IDENTIFICAR HORÁRIO LOCAL
// =====================================

function getActivityHour(date) {
    const hourPart =
        activityHourFormatter
            .formatToParts(date)
            .find(part =>
                part.type === "hour"
            );

    const hour = Number(
        hourPart?.value
    );

    if (
        !Number.isInteger(hour) ||
        hour < 0 ||
        hour > 23
    ) {
        fail(
            "Horário da venda inconsistente.",
            503
        );
    }

    return hour;
}

// =====================================
// CRIAR MATRIZ DE MOVIMENTO
// =====================================

function createActivity() {
    const cells = [];

    for (
        let weekday = 1;
        weekday <= 7;
        weekday++
    ) {
        for (
            let hour = 0;
            hour < 24;
            hour++
        ) {
            cells.push({
                weekday,

                hour,

                summary:
                    createSummary()
            });
        }
    }

    return {
        cells
    };
}

// =====================================
// ACUMULAR VENDA POR DIA E HORÁRIO
// =====================================

function accumulateActivity(
    activity,
    order,
    financial
) {
    // Utiliza o mesmo horário considerado
    // pelo relatório financeiro.

    const soldAt =
        getSoldAt(order);

    const weekday =
        getActivityWeekday(
            localDate(soldAt)
        );

    const hour =
        getActivityHour(soldAt);

    const index =
        (weekday - 1) * 24 +
        hour;

    const cell =
        activity.cells[index];

    if (
        !cell ||
        cell.weekday !== weekday ||
        cell.hour !== hour
    ) {
        fail(
            "Agrupamento de movimento inconsistente.",
            503
        );
    }

    // Reaproveita as regras financeiras
    // já utilizadas pelo relatório.

    accumulateSale(
        cell.summary,
        order,
        financial
    );
}

// =====================================
// CONSOLIDAR INDICADORES
// =====================================

function summarizeActivity(rows) {
    const summary =
        Object.fromEntries(
            SUMMARY_FIELDS.map(
                field => [field, 0]
            )
        );

    for (const row of rows) {
        for (const field of SUMMARY_FIELDS) {
            summary[field] =
                addAmounts(
                    summary[field],
                    row.summary[field]
                );
        }
    }

    summary.averageTicketInCents =
        summary.validSales > 0

            ? Math.round(
                summary.netInCents /
                summary.validSales
            )

            : null;

    return summary;
}

// =====================================
// CONTAR DIAS DO INTERVALO
// =====================================

function countActivityDays(
    range,
    asOfDate
) {
    const days = Array.from(
        { length: 7 },
        () => ({
            calendarDays: 0,
            elapsedCalendarDays: 0
        })
    );

    let current =
        range.startDate;

    while (
        current <= range.endDate
    ) {
        const weekday =
            getActivityWeekday(current);

        const item =
            days[weekday - 1];

        item.calendarDays += 1;

        if (current <= asOfDate) {
            item.elapsedCalendarDays += 1;
        }

        current = nextDay(current);
    }

    return days;
}

// =====================================
// VALIDAR TOTAIS FINANCEIROS
// =====================================

function validateActivityTotals(
    rows,
    summary
) {
    const totals =
        summarizeActivity(rows);

    for (const field of SUMMARY_FIELDS) {
        if (
            totals[field] !==
            summary[field]
        ) {
            fail(
                "Os indicadores de movimento não foram conciliados.",
                503
            );
        }
    }

    if (
        totals.averageTicketInCents !==
        summary.averageTicketInCents
    ) {
        fail(
            "Ticket médio do movimento inconsistente.",
            503
        );
    }

    return totals;
}

// =====================================
// FINALIZAR ANÁLISE DE MOVIMENTO
// =====================================

function finalizeActivity(
    activity,
    summary,
    range
) {
    const asOfDate =
        localDate(new Date());

    const calendar =
        countActivityDays(
            range,
            asOfDate
        );

    // =====================================
    // MATRIZ: 7 DIAS X 24 HORAS
    // =====================================

    const matrix =
        activity.cells.map(cell => ({
            weekday:
                cell.weekday,

            hour:
                cell.hour,

            summary:
                summarizeActivity([cell])
        }));

    // =====================================
    // AGRUPAMENTO POR DIA DA SEMANA
    // =====================================

    const weekdays =
        ACTIVITY_WEEKDAYS.map(day => {
            const rows =
                matrix.filter(
                    item =>
                        item.weekday ===
                        day.weekday
                );

            const counts =
                calendar[day.weekday - 1];

            return {
                weekday:
                    day.weekday,

                name:
                    day.name,

                calendarDays:
                    counts.calendarDays,

                elapsedCalendarDays:
                    counts.elapsedCalendarDays,

                summary:
                    summarizeActivity(rows)
            };
        });

    // =====================================
    // AGRUPAMENTO POR HORÁRIO
    // =====================================

    const hours = Array.from(
        { length: 24 },

        (_, hour) => ({
            hour,

            summary:
                summarizeActivity(
                    matrix.filter(
                        item =>
                            item.hour === hour
                    )
                )
        })
    );

    // =====================================
    // VALIDAR E CONCILIAR
    // =====================================

    const totals =
        validateActivityTotals(
            matrix,
            summary
        );

    validateActivityTotals(
        weekdays,
        summary
    );

    validateActivityTotals(
        hours,
        summary
    );

    const calendarDays =
        weekdays.reduce(
            (total, item) =>
                total + item.calendarDays,

            0
        );

    const elapsedCalendarDays =
        weekdays.reduce(
            (total, item) =>
                total + item.elapsedCalendarDays,

            0
        );

    if (
        calendarDays !== range.days ||
        elapsedCalendarDays > calendarDays
    ) {
        fail(
            "Calendário da análise de movimento inconsistente.",
            503
        );
    }

    // =====================================
    // RESULTADO
    // =====================================

    return {
        basis:
            "sales_date_current_refunds",

        timeZone:
            TIME_ZONE,

        asOfDate,

        calendarDays,

        elapsedCalendarDays,

        complete:
            summary.excludedSales === 0,

        totals,

        weekdays,

        hours,

        matrix
    };
}

function getPeriodKey(order, groupBy) {
    const day =
        localDate(getSoldAt(order));

    return groupBy === "month"
        ? day.slice(0, 7)
        : day;
}

// =====================================
// CONCILIAR AGRUPAMENTOS
// =====================================

function validateGroups(groups, summary) {
    for (const field of SUMMARY_FIELDS) {
        const total = groups.reduce(
            (sum, item) =>
                addAmounts(
                    sum,
                    item.summary[field]
                ),

            0
        );

        if (total !== summary[field]) {
            fail(
                "Totais do relatório inconsistentes.",
                503
            );
        }
    }

    for (const field of PROFIT_FIELDS) {
        const total = groups.reduce(
            (sum, item) =>
                addAmounts(
                    sum,
                    item.summary.profitability[field]
                ),

            0
        );

        if (
            total !==
                summary.profitability[field]
        ) {
            fail(
                "Totais de lucratividade inconsistentes.",
                503
            );
        }
    }
}

// =====================================
// CONSULTA CENTRALIZADA AO MONGODB
// =====================================

function createSalesCursor(
    storeId,
    range,
    channel,
    managerial = false
) {
    const filter = buildFilter(
        storeId,
        range,
        channel
    );

    const projection = {
        store: 1,
        channel: 1,
        status: 1,
        paymentSchemaVersion: 1,
        paymentEnvironment: 1,
        paymentStatus: 1,
        total: 1
    };

    // Consultar custos e dados históricos
    // somente nas rotas gerenciais.

    if (managerial) {
        Object.assign(projection, {
            paidAt: 1,
            createdAt: 1,
            subtotal: 1,
            adjustedSubtotal: 1,

            "manualDiscount.amount": 1,
            "manualSurcharge.amount": 1,
            "serviceFee.amount": 1,

            deliveryFee: 1,

            "stockReservation.status": 1,

            "items.product": 1,
            "items.storeProduct": 1,
            "items.name": 1,
            "items.category": 1,
            "items.quantity": 1,
            "items.unitPrice": 1,
            "items.subtotal": 1,
            "items.unitCostInCents": 1
        });
    }

    const pipeline = [
        {
            $match: filter
        },

        {
            $project: projection
        },

        {
            $lookup: {
                from:
                    Payment.collection.name,

                localField: "_id",

                foreignField: "order",

                pipeline: [
                    {
                        $project: {
                            store: 1,
                            method: 1,
                            currency: 1,
                            amountInCents: 1,
                            refundedAmountInCents: 1,
                            status: 1,
                            approvedAt: 1,
                            approvedAttempt: 1
                        }
                    }
                ],

                as: "financialPayments"
            }
        }
    ];

    if (managerial) {
        pipeline.push({
            $lookup: {
                from:
                    PdvSaleCancellation.collection.name,

                localField: "_id",

                foreignField: "order",

                pipeline: [
                    {
                        $project: {
                            store: 1,
                            order: 1,
                            environment: 1,
                            refundInCents: 1,
                            refundConfirmed: 1,
                            stockReturnConfirmed: 1,
                            returnedItems: 1
                        }
                    }
                ],

                as: "cancellationRecords"
            }
        });
    }

    return Order.aggregate(pipeline)
        .option({
            readConcern: {
                level: "snapshot"
            },

            maxTimeMS:
                managerial ? 60000 : 15000
        })
        .cursor({
            batchSize: 100
        });
}

// =====================================
// TRATAMENTO DE ERROS
// =====================================

function handleError(error, res) {
    if (error.statusCode) {
        return res.status(
            error.statusCode
        ).json({
            message: error.message
        });
    }

    console.error(
        "[PDV SALES SUMMARY]",
        error.name,
        error.code || ""
    );

    return res.status(503).json({
        message:
            "Não foi possível calcular os indicadores financeiros."
    });
}

// =====================================
// RESUMO FINANCEIRO DIÁRIO
// =====================================

async function getSalesSummary(req, res) {
    res.set("Cache-Control", "no-store");

    let cursor = null;

    try {
        const range =
            getDateRange(req.query.date);

        const channel =
            readChannel(req.query.channel);

        const storeId =
            req.store._id;

        const summary =
            createSummary();

        cursor = createSalesCursor(
            storeId,
            range,
            channel
        );

        for await (const order of cursor) {
            const result = validateSale(
                order,
                storeId
            );

            accumulateSale(
                summary,
                order,
                result
            );
        }

        finalizeSummary(summary);

        return res.json({
            store: {
                _id: String(storeId),
                name: req.store.name
            },

            date: range.day,
            channel,

            timeZone: TIME_ZONE,
            environment: "test",

            calculatedAt: new Date(),

            basis:
                "sales_date_current_refunds",

            interval: {
                start: range.start,
                endExclusive: range.end
            },

            summary
        });

    } catch (error) {
        return handleError(error, res);

    } finally {
        if (cursor) {
            await cursor.close()
                .catch(() => {});
        }
    }
}

// =====================================
// RELATÓRIO GERENCIAL
// =====================================

async function getSalesReport(req, res) {
    res.set("Cache-Control", "no-store");

    let cursor = null;

    try {
        await verifyOwnerAccess(req);

        const range =
            getReportRange(req.query);

        const channel =
            readChannel(req.query.channel);

        const storeId =
            req.store._id;

        const summary =
            createReportSummary();

        const ranking =
            createRanking();

        const activity =
            createActivity();

        const periods =
            createPeriods(range);

        const channelSummaries =
            new Map([
                [
                    "store",
                    createReportSummary()
                ],
                [
                    "online",
                    createReportSummary()
                ],
                [
                    "unknown",
                    createReportSummary()
                ]
            ]);

        cursor = createSalesCursor(
            storeId,
            range,
            channel,
            true
        );

        // Processar cada venda uma vez.
        //
        // A mesma consulta alimenta:
        // - Resumo geral;
        // - Períodos;
        // - Canais;
        // - Produtos;
        // - Categorias.

        for await (const order of cursor) {
            const financial =
                validateSale(
                    order,
                    storeId
                );

            const fullyReturned =
                financial.valid &&
                financial.refundedInCents > 0 &&
                hasConfirmedFullReturn(
                    order,
                    financial
                );

            const merchandise =
                financial.valid &&
                financial.refundedInCents === 0

                    ? readMerchandise(
                        order,
                        financial
                    )

                    : null;

            const profitability =
                calculateProfitability(
                    order,
                    financial,
                    merchandise,
                    fullyReturned
                );

            const periodKey =
                getPeriodKey(
                    order,
                    range.groupBy
                );

            const period =
                periods.get(periodKey);

            if (!period) {
                fail(
                    "Venda localizada fora do período solicitado.",
                    503
                );
            }

            const channelKey =
                ["store", "online"].includes(
                    order.channel
                )

                    ? order.channel

                    : "unknown";

            const channelSummary =
                channelSummaries.get(
                    channelKey
                );

            for (
                const target of [
                    summary,
                    period,
                    channelSummary
                ]
            ) {
                accumulateSale(
                    target,
                    order,
                    financial
                );

                accumulateProfitability(
                    target,
                    profitability
                );
            }

            accumulateRanking(
                ranking,
                order,
                financial,
                merchandise,
                fullyReturned
            );

            accumulateActivity(
                activity,
                order,
                financial
            );
        }

        finalizeReportSummary(summary);

        const periodResults =
            [...periods.entries()]
                .map(([period, values]) => ({
                    period,

                    summary:
                        finalizeReportSummary(
                            values
                        )
                }));

        const channelResults =
            [...channelSummaries.entries()]
                .filter(([key, values]) =>
                    key !== "unknown" ||
                    values.totalRecords > 0
                )
                .map(([name, values]) => ({
                    channel: name,

                    summary:
                        finalizeReportSummary(
                            values
                        )
                }));

        validateGroups(
            periodResults,
            summary
        );

        validateGroups(
            channelResults,
            summary
        );

        const rankingResult =
            finalizeRanking(
                ranking,
                summary
            );

        const activityResult =
            finalizeActivity(
                activity,
                summary,
                range
            );

        // =====================================
        // RESULTADO DO RELATÓRIO
        // =====================================

        return res.json({
            store: {
                _id: String(storeId),
                name: req.store.name
            },

            reportType:
                range.year !== null
                    ? "annual"
                    : "custom",

            year: range.year,

            startDate: range.startDate,
            endDate: range.endDate,
            days: range.days,
            groupBy: range.groupBy,

            channel,

            timeZone: TIME_ZONE,

            environment: "test",

            calculatedAt: new Date(),

            basis:
                "sales_date_current_refunds",

            profitabilityBasis:
                "historical_product_cost",

            interval: {
                start: range.start,
                endExclusive: range.end
            },

            summary,

            periods: periodResults,

            channels: channelResults,

            ranking: rankingResult,

            activity: activityResult
        });

    } catch (error) {
        return handleError(error, res);

    } finally {
        if (cursor) {
            await cursor.close()
                .catch(() => {});
        }
    }
}

// =====================================
// EXPORTAR CONTROLLERS
// =====================================

module.exports = {
    getSalesSummary,
    getSalesReport
};

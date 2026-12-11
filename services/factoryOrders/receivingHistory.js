const { factoryReceiptError, factoryReceiptOrderItems } = require("./receivingCalculation");

const { factoryOrderDisplayStatus } = require("../../utils/factoryOrders/status");

const { factoryStockPostingEnabled } = require("../../utils/factoryOrders/stockPostingPolicy");

const FACTORY_RECEIVING_MAX_RECORDS = 100;

const FACTORY_RECEIVING_MAX_LINES = 10000;

function factoryReceivingState(order) {

    return order.factoryReceiving || {

        revision: 0,

        records: []
    };
}

function summarizeFactoryReceiving(order) {

    const originals =
        factoryReceiptOrderItems(order);

    const state =
        factoryReceivingState(order);

    const accumulated = new Map();

    for (const [code, item] of originals) {

        accumulated.set(code, {

            factoryCode: code,

            description: item.description,

            expectedUnits: item.factoryUnits,

            goodUnits: 0,

            damagedUnits: 0,

            conferences: 0,

            pendingReviewUnits: 0,

            postedUnits: 0
        });
    }

    for (const record of state.records) {

        if (record.status === "rejected") {
            continue;
        }

        for (const item of record.items) {

            const current =
                accumulated.get(item.factoryCode);

            if (!current) {

                throw factoryReceiptError(

                    409,

                    "Histórico de recebimento inconsistente."
                );
            }

            current.goodUnits += item.goodUnits;

            current.damagedUnits +=
                item.damagedUnits;

            current.conferences++;

            if (record.status === "pending_review") {

                current.pendingReviewUnits +=
                    item.goodUnits;
            }

            if (record.status === "posted") {

                current.postedUnits +=
                    item.goodUnits;
            }
        }
    }

    const items =
        [...accumulated.values()].map(item => ({

            ...item,

            pendingUnits: Math.max(

                0,

                item.expectedUnits -
                    item.goodUnits
            ),

            excessGoodUnits: Math.max(

                0,

                item.goodUnits -
                    item.expectedUnits
            ),

            counted:
                item.conferences > 0
        }));

    const totals = {

        expectedUnits: 0,

        goodUnits: 0,

        damagedUnits: 0,

        pendingUnits: 0,

        excessGoodUnits: 0,

        pendingReviewUnits: 0,

        postedUnits: 0,

        uncountedProducts: 0
    };

    for (const item of items) {

        for (const key of [

            "expectedUnits",

            "goodUnits",

            "damagedUnits",

            "pendingUnits",

            "excessGoodUnits",

            "pendingReviewUnits",

            "postedUnits"

        ]) {

            totals[key] += item[key];
        }

        if (!item.counted) {

            totals.uncountedProducts++;
        }
    }

    if (

        Object.values(totals).some(
            value =>
                !Number.isSafeInteger(value) ||
                value < 0
        )

    ) {

        throw factoryReceiptError(

            409,

            "Totais acumulados inconsistentes."
        );
    }

    let status = "not_received";

    if (state.records.some(
        record => record.status !== "rejected"
    )) {

        status = totals.pendingUnits === 0

            ? "fully_counted"

            : "partially_received";
    }

    return {

        revision: state.revision,

        status,

        recordCount: state.records.length,

        pendingReviewCount:

            state.records.filter(
                item => item.status === "pending_review"
            ).length,

        items,

        totals
    };
}

// =====================================
// SERIALIZAR RECEBIMENTOS
// =====================================

function serializeFactoryReceivingRecord(record) {

    return {
        clientRequestId: record.clientRequestId,


        _id: String(record._id),

        orderRevision:
            record.orderRevision,

        receivingRevision:
            record.receivingRevision,

        status:
            record.status,

        items:
            record.items,

        notes:
            record.notes,

        countedBy:
            String(record.countedBy),

        countedAt:
            record.countedAt,

        reviewedBy:

            record.reviewedBy

                ? String(record.reviewedBy)

                : null,

        reviewedAt:
            record.reviewedAt || null,

        reviewNotes:
            record.reviewNotes || "",

        excessAcknowledged:
            record.excessAcknowledged === true,

        postedBy: record.postedBy
            ? String(record.postedBy)
            : null,

        postedAt: record.postedAt || null


    };
}

function factoryReceivingResponse(order) {

    const state =
        factoryReceivingState(order);

    return {

        storeId: String(order.store),

        supplierId: String(order.supplier),

        orderId: String(order._id),

        revision: order.revision,

        receiving:
            summarizeFactoryReceiving(order),

        records:

            state.records.map(
                serializeFactoryReceivingRecord
            ),

        stockPostingEnabled: factoryStockPostingEnabled(),

        displayStatus: factoryOrderDisplayStatus(order)
    };
}

// =====================================
// CONSULTAR HISTORICO
// =====================================

module.exports = {
    FACTORY_RECEIVING_MAX_RECORDS,
    FACTORY_RECEIVING_MAX_LINES,
    factoryReceivingState,
    summarizeFactoryReceiving,
    serializeFactoryReceivingRecord,
    factoryReceivingResponse
};


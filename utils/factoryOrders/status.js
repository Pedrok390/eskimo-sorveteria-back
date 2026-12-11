function factoryOrderDisplayStatus(order) {

    if (order.status === "cancelled") {
        return "cancelled";
    }

    const dispatch = order.emailDispatch;

    if (!dispatch) {
        return "draft";
    }

    if (
        ["reserved", "sending"].includes(dispatch.status)
    ) {
        return "sending";
    }

    if (dispatch.status === "uncertain") {
        return "send_uncertain";
    }

    if (dispatch.status === "rejected") {
        return "send_blocked";
    }

    if (dispatch.status !== "accepted") {
        return "unknown";
    }

    const records = (
        order.factoryReceiving?.records || []
    ).filter(record => record.status !== "rejected");

    if (!records.length) {
        return "awaiting_receiving";
    }

    if (
        !Array.isArray(order.items) ||
        !order.items.length
    ) {

        return "unknown";
    }

    const received = new Map();
    const posted = new Map();

    for (const record of records) {

        for (const item of record.items) {

            received.set(

                item.factoryCode,

                (received.get(item.factoryCode) || 0) +
                    item.goodUnits
            );

            if (record.status === "posted") {

                posted.set(

                    item.factoryCode,

                    (posted.get(item.factoryCode) || 0) +
                        item.goodUnits
                );
            }
        }
    }

    const fullyReceived = order.items.every(item =>

        (received.get(item.factoryCode) || 0) >=
            item.factoryUnits
    );

    const fullyPosted = order.items.every(item =>

        (posted.get(item.factoryCode) || 0) >=
            item.factoryUnits
    );

    const pendingReview = records.some(record =>

        record.status === "pending_review"
    );

    const pendingStock = records.some(record =>

        record.status === "approved"
    );

    if (!fullyReceived) {
        return "partially_received";
    }

    if (pendingReview) {
        return "awaiting_approval";
    }

    if (pendingStock) {
        return "awaiting_stock";
    }

    if (fullyPosted) {
        return "completed";
    }

    return "unknown";
}

module.exports = { factoryOrderDisplayStatus };



const PAYMENT_STATUS = Object.freeze({

    PENDING: "pending",

    PROCESSING: "processing",

    APPROVED: "approved",

    REJECTED: "rejected",

    CANCELLED: "cancelled",

    PARTIALLY_REFUNDED: "partially_refunded",

    REFUNDED: "refunded",

    NEEDS_REVIEW: "needs_review"

});

const ATTEMPT_STATUS = Object.freeze({

    CREATING: "creating",

    PENDING: "pending",

    PROCESSING: "processing",

    APPROVED: "approved",

    REJECTED: "rejected",

    CANCELLED: "cancelled",

    EXPIRED: "expired",

    PARTIALLY_REFUNDED: "partially_refunded",

    REFUNDED: "refunded",

    NEEDS_REVIEW: "needs_review"

});

const ORDER_PAYMENT_STATUS = Object.freeze({

    UNPAID: "unpaid",

    PARTIALLY_PAID: "partially_paid",

    PAID: "paid",

    PARTIALLY_REFUNDED: "partially_refunded",

    REFUNDED: "refunded",

    NEEDS_REVIEW: "needs_review"

});

module.exports = {

    PAYMENT_STATUS,

    ATTEMPT_STATUS,

    ORDER_PAYMENT_STATUS

};

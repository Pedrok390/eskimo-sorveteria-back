
"use strict";

function buildFiscalCancellationStatus(
    fiscal,
    role
) {

    const issued = fiscal?.issued;

    const hasNumber =
        Boolean(fiscal?.number);

    let documentStatus = "unknown";

    if (issued === false && !hasNumber) {

        documentStatus = "not_issued";

    } else if (issued === true && hasNumber) {

        documentStatus = "issuance_recorded";
    }

    const requiresFiscalReview =
        documentStatus !== "not_issued";

    const ownerPermission =
        role === "owner";

    let reason;

    if (!requiresFiscalReview) {

        reason = "NOT_ISSUED";

    } else if (!ownerPermission) {

        reason = "OWNER_REQUIRED";

    } else if (documentStatus === "unknown") {

        reason = "FISCAL_STATUS_UNVERIFIED";

    } else {

        reason = "FISCAL_CANCELLATION_DISABLED";
    }

    return {

        documentStatus,

        requiresFiscalReview,

        ownerPermission,

        authorizationVerified: false,

        canCancelFiscal: false,

        emissionEnabled: false,

        reason
    };
}

module.exports = {

    buildFiscalCancellationStatus
};

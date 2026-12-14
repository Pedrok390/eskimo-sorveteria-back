"use strict";

module.exports = function requireManagementOwner(
    req,
    res,
    next
) {

    const user = req.authenticatedUser;

    if (
        !user ||
        user.active !== true ||
        user.role !== "owner"
    ) {

        return res.status(403).send({
            code: "MANAGEMENT_OWNER_REQUIRED",
            message:
                "Opera\u00e7\u00e3o exclusiva do propriet\u00e1rio."
        });
    }

    return next();
};

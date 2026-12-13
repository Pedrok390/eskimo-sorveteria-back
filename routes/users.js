
"use strict";

const router = require("express").Router();

const { rateLimit } =
    require("express-rate-limit");

const auth =
    require("../middlewares/auth");

const owner =
    require("../middlewares/owner");

const {

    login,

    getCurrentUser,

    changeTemporaryPassword

} = require("../controllers/managementAuthentication");

const {

    createEmployee,
    updateEmployee,
    resetTemporaryPassword,

    getEmployees,

    disableEmployee,

    enableEmployee

} = require("../controllers/employeeManagement");

const {
    requestRecovery,
    verifyRecovery
} = require("../controllers/employeeRecovery");

function createLimiter(limit) {

    return rateLimit({

        windowMs: 15 * 60 * 1000,

        limit,

        standardHeaders: "draft-7",

        legacyHeaders: false,

        message: {

            message:

                "Limite de tentativas atingido. Tente novamente mais tarde."
        }
    });
}

router.post(

    "/signin",

    createLimiter(30),

    login
);

router.post(
    "/recover-password",
    createLimiter(10),
    requestRecovery
);

router.post(
    "/recover-password/verify",
    createLimiter(30),
    verifyRecovery
);

router.get(
    "/me",

    auth,

    getCurrentUser
);

router.post(

    "/change-temporary-password",

    createLimiter(20),

    auth.createManagementAuth({

        purpose: "password_change"
    }),

    changeTemporaryPassword
);

router.get(

    "/employees",

    auth,

    owner,

    getEmployees
);

router.post(

    "/employees",

    auth,

    owner,

    createLimiter(20),

    createEmployee
);

router.post(

    "/employees/:userId/reset-password",

    auth,

    owner,

    createLimiter(20),

    resetTemporaryPassword
);

router.patch(

    "/employees/:userId",

    auth,

    owner,

    createLimiter(30),

    updateEmployee
);

router.patch(

    "/employees/:userId/disable",

    auth,

    owner,

    disableEmployee
);

router.patch(

    "/employees/:userId/enable",

    auth,

    owner,

    enableEmployee
);

module.exports = router;

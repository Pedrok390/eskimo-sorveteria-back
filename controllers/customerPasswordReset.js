"use strict";

const crypto = require("node:crypto");
const bcrypt = require("bcryptjs");

const Client = require("../models/clients");

const CustomerPasswordResetCode =
    require("../models/customerPasswordResetCode");

const ResetGrant =
    require("../models/customerPasswordResetGrant");

const resend = require("../utils/resend");

const { sendAuthEmail } = require("../utils/customerAuthEmail");

const {
    createCustomerLoginCodeService
} = require("../services/customerLoginCode");

const {
    createCustomerPasswordResetService
} = require("../services/customerPasswordReset");

async function sendMessage({
    customer,
    subject,
    kind,
    code
}) {

    const response = await sendAuthEmail(resend, kind, code, {
        from:
            "Eskimó Sorveteria <" +
            process.env.EMAIL_FROM +
            ">",

        to: customer.email,
        subject
    });

    if (
        response?.error ||
        !response?.data?.id
    ) {
        throw new Error("Falha no envio de email.");
    }
}

function getService() {

    const masterSecret =
        process.env.CUSTOMER_PASSWORD_RESET_SECRET ||
        process.env.CUSTOMER_LOGIN_CODE_SECRET ||
        process.env.JWT_SECRET;

    if (!masterSecret?.trim()) {

        throw new Error(
            "Chave de recuperação não configurada."
        );
    }

    // Chave derivada exclusivamente para recuperacao.

    const secret = crypto
        .createHmac("sha256", masterSecret)
        .update("eskimo-password-reset-v1")
        .digest("hex");

    const codes = createCustomerLoginCodeService({

        LoginCode: CustomerPasswordResetCode,

        secret,

        async deliver({ customer, code }) {

            await sendMessage({

                customer,

                subject:
                    "Recuperação de senha - Eskimó Campinho",

                kind: "reset",

                code
            });
        }
    });

    return createCustomerPasswordResetService({

        Client,

        ResetGrant,

        codes,

        hashPassword:
            password => bcrypt.hash(password, 10),

        async notifyPasswordChanged(customer) {

            await sendMessage({

                customer,

                subject:
                    "Sua senha foi alterada - Eskimó Campinho",

                kind: "passwordChanged",

                code: null
            });
        }
    });
}

module.exports.requestPasswordReset = async (
    req,
    res,
    next
) => {

    try {

        const {
            status,
            ...body
        } = await getService().request(
            req.body.email
        );

        return res.status(status).send(body);

    } catch (error) {

        return next(error);
    }
};

module.exports.verifyPasswordResetCode = async (
    req,
    res,
    next
) => {

    try {

        res.setHeader("Cache-Control", "no-store");

        const {
            status,
            ...body
        } = await getService().verify({

            email: req.body.email,

            code: req.body.code
        });

        return res.status(status).send(body);

    } catch (error) {

        return next(error);
    }
};

module.exports.resetPassword = async (
    req,
    res,
    next
) => {

    try {

        const {
            status,
            ...body
        } = await getService().reset({

            email: req.body.email,

            resetToken: req.body.resetToken,

            password: req.body.password,

            confirmation: req.body.confirmation
        });

        return res.status(status).send(body);

    } catch (error) {

        return next(error);
    }
};

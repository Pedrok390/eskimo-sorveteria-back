"use strict";

const crypto = require("node:crypto");

const {
    rateLimit
} = require("express-rate-limit");

const {
    validateCustomerAuthInput
} = require("../utils/customerAuthValidation");

// =====================================
// POLITICAS DE LIMITACAO
// =====================================

const FIFTEEN_MINUTES =
    15 * 60 * 1000;

const ONE_HOUR =
    60 * 60 * 1000;

const policies = Object.freeze({

    check: Object.freeze({

        windowMs: FIFTEEN_MINUTES,

        ipLimit: 60
    }),

    signup: Object.freeze({

        windowMs: ONE_HOUR,

        ipLimit: 10,

        emailLimit: 3
    }),

    password: Object.freeze({

        windowMs: FIFTEEN_MINUTES,

        ipLimit: 40,

        emailLimit: 10
    }),

    sendCode: Object.freeze({

        windowMs: FIFTEEN_MINUTES,

        ipLimit: 12,

        emailLimit: 3
    }),

    verifyCode: Object.freeze({

        windowMs: FIFTEEN_MINUTES,

        ipLimit: 60,

        emailLimit: 15
    })
});

// =====================================
// PROIBIR CACHE DE AUTENTICACAO
// =====================================

function noAuthCache(req, res, next) {

    res.setHeader(
        "Cache-Control",
        "no-store"
    );

    res.setHeader(
        "Pragma",
        "no-cache"
    );

    return next();
}

// =====================================
// VALIDAR DADOS
// =====================================

function validateInput(operation) {

    return function customerInput(
        req,
        res,
        next
    ) {

        const result =
            validateCustomerAuthInput(
                operation,
                req.body
            );

        if (!result.valid) {

            return res.status(400).send({

                message: result.message
            });
        }

        // Preservar campos adicionais que possam
        // pertencer ao contrato atual da API.

        req.body = {

            ...req.body,

            ...result.data
        };

        return next();
    };
}

// =====================================
// IDENTIFICADOR DO E-MAIL
// =====================================

function emailKey(req) {

    return crypto
        .createHash("sha256")
        .update(req.body.email)
        .digest("hex");
}

// =====================================
// RESPOSTA DE LIMITE ATINGIDO
// =====================================

function limitHandler(
    req,
    res
) {

    return res.status(429).send({

        code: "CUSTOMER_AUTH_RATE_LIMIT",

        message:
            "Muitas solicitacoes. Aguarde alguns minutos e tente novamente."
    });
}

// =====================================
// CRIAR LIMITADOR
// =====================================

function createLimiter({
    windowMs,
    limit,
    keyGenerator
}) {

    const options = {

        windowMs,

        limit,

        standardHeaders: "draft-7",

        legacyHeaders: false,

        skipSuccessfulRequests: false,

        handler: limitHandler
    };

    if (keyGenerator) {

        options.keyGenerator =
            keyGenerator;
    }

    return rateLimit(options);
}

// =====================================
// PROTEGER OPERACAO
// =====================================

function createCustomerAuthProtection(
    operation,
    policy = policies[operation]
) {

    if (
        !policies[operation] ||
        !policy
    ) {

        throw new Error(
            "Politica de autenticacao invalida."
        );
    }

    const middlewares = [

        noAuthCache,

        createLimiter({

            windowMs: policy.windowMs,

            limit: policy.ipLimit
        }),

        validateInput(operation)
    ];

    if (policy.emailLimit) {

        middlewares.push(

            createLimiter({

                windowMs: policy.windowMs,

                limit: policy.emailLimit,

                keyGenerator: emailKey
            })
        );
    }

    return middlewares;
}

const customerAuthProtection = {

    check:
        createCustomerAuthProtection(
            "check"
        ),

    signup:
        createCustomerAuthProtection(
            "signup"
        ),

    password:
        createCustomerAuthProtection(
            "password"
        ),

    sendCode:
        createCustomerAuthProtection(
            "sendCode"
        ),

    verifyCode:
        createCustomerAuthProtection(
            "verifyCode"
        )
};

module.exports = {

    policies,

    emailKey,

    validateInput,

    createCustomerAuthProtection,

    customerAuthProtection
};

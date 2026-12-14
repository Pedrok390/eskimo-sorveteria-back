"use strict";

const crypto = require("node:crypto");

const jwt = require("jsonwebtoken");

// =====================================
// POLITICAS DA SESSAO
// =====================================

const SESSION_SECONDS =
    7 * 24 * 60 * 60;

const TOKEN_ISSUER =
    "eskimo-api";

const TOKEN_AUDIENCE =
    "eskimo-customer";

const TOKEN_ALGORITHM =
    "HS256";

const OBJECT_ID_PATTERN =
    /^[a-f0-9]{24}$/i;

const SESSION_ID_PATTERN =
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

// =====================================
// CRIAR SERVICO
// =====================================

function createCustomerSessionService({

    CustomerSession,

    secret,

    now = Date.now,

    makeId = crypto.randomUUID

}) {

    if (

        typeof secret !== "string" ||

        !secret.trim()

    ) {

        throw new Error(

            "Chave de sessao nao configurada."
        );
    }

    // =================================
    // EMITIR TOKEN
    // =================================

    async function issue(customer) {

        if (!customer?.active) {

            throw new Error(

                "Cliente indisponivel para autenticacao."
            );
        }

        const customerId =
            String(customer._id);

        if (
            !OBJECT_ID_PATTERN.test(customerId)
        ) {

            throw new Error(

                "Identificador de cliente invalido."
            );
        }

        const sessionId =
            makeId();

        if (
            !SESSION_ID_PATTERN.test(sessionId)
        ) {

            throw new Error(

                "Identificador de sessao invalido."
            );
        }

        const issuedAt =
            Math.floor(now() / 1000);

        const expiresAt =
            new Date(

                (issuedAt + SESSION_SECONDS) *
                1000
            );

        const token = jwt.sign(

            {

                _id: customerId,

                type: "customer",

                version: 2,

                iat: issuedAt
            },

            secret,

            {

                algorithm: TOKEN_ALGORITHM,

                issuer: TOKEN_ISSUER,

                audience: TOKEN_AUDIENCE,

                jwtid: sessionId,

                expiresIn: SESSION_SECONDS
            }
        );

        // Somente retornar o token apos
        // a sessao ser registrada no MongoDB.

        await CustomerSession.create({

            _id: sessionId,

            customer: customerId,

            passwordVersion:
                customer.passwordVersion ?? 0,

            createdAt:
                new Date(issuedAt * 1000),

            expiresAt,

            revokedAt: null
        });

        return token;
    }

    // =================================
    // VALIDAR TOKEN
    // =================================

    function verifyToken(token) {

        if (

            typeof token !== "string" ||

            !token.length ||

            token.length > 4096

        ) {

            return null;
        }

        try {

            const payload = jwt.verify(

                token,

                secret,

                {

                    algorithms: [
                        TOKEN_ALGORITHM
                    ],

                    issuer: TOKEN_ISSUER,

                    audience: TOKEN_AUDIENCE,

                    clockTimestamp:
                        Math.floor(now() / 1000)
                }
            );

            if (

                payload.type !== "customer" ||

                payload.version !== 2 ||

                !OBJECT_ID_PATTERN.test(
                    String(payload._id || "")
                ) ||

                typeof payload.jti !== "string" ||

                !SESSION_ID_PATTERN.test(
                    payload.jti
                ) ||

                !Number.isInteger(payload.exp) ||

                !Number.isInteger(payload.iat) ||

                payload.exp - payload.iat !==
                    SESSION_SECONDS ||

                payload.iat >
                    Math.floor(now() / 1000)

            ) {

                return null;
            }

            return payload;

        } catch {

            return null;
        }
    }

    // =================================
    // VALIDAR SESSAO REGISTRADA
    // =================================

    async function authenticate(token) {

        const payload =
            verifyToken(token);

        if (!payload) {

            return null;
        }

        const session =
            await CustomerSession.findOne({

                _id: payload.jti,

                customer: payload._id,

                revokedAt: null,

                expiresAt: {

                    $gt: new Date(now())
                }
            });

        if (!session) {

            return null;
        }

        return {

            customerId: payload._id,

            sessionId: payload.jti,

            passwordVersion:
                session.passwordVersion ?? 0
        };
    }

    // =================================
    // REVOGAR SESSAO INDIVIDUAL
    // =================================

    async function revoke({
        customerId,
        sessionId
    }) {

        if (

            !OBJECT_ID_PATTERN.test(
                String(customerId || "")
            ) ||

            typeof sessionId !== "string" ||

            !SESSION_ID_PATTERN.test(sessionId)

        ) {

            throw new Error(

                "Identificacao de sessao invalida."
            );
        }

        await CustomerSession.updateOne(

            {

                _id: sessionId,

                customer: customerId,

                revokedAt: null
            },

            {

                $set: {

                    revokedAt:
                        new Date(now())
                }
            }
        );
    }

    return {

        issue,

        verifyToken,

        authenticate,

        revoke
    };
}

// =====================================
// SERVICO DO AMBIENTE ATUAL
// =====================================

function getCustomerSessionService() {

    const CustomerSession =
        require("../models/customerSession");

    return createCustomerSessionService({

        CustomerSession,

        secret:

            process.env.CUSTOMER_JWT_SECRET ||

            process.env.JWT_SECRET
    });
}

module.exports = {

    SESSION_SECONDS,

    TOKEN_ISSUER,

    TOKEN_AUDIENCE,

    TOKEN_ALGORITHM,

    createCustomerSessionService,

    getCustomerSessionService
};

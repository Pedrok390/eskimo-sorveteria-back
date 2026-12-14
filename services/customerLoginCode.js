"use strict";

const crypto = require("node:crypto");

// =====================================
// POLITICAS DE SEGURANCA
// =====================================

const CODE_VALIDITY_MS =
    5 * 60 * 1000;

const RESEND_INTERVAL_MS =
    60 * 1000;

const MAX_ATTEMPTS = 5;

// =====================================
// GERACAO E PROTECAO DO CODIGO
// =====================================

function generateCode() {

    return crypto
        .randomInt(100000, 1000000)
        .toString();
}

function hashLoginCode({
    customerId,
    issueId,
    code,
    secret,
    passwordVersion = 0
}) {

    if (
        typeof secret !== "string" ||
        !secret.trim()
    ) {

        throw new Error(
            "Chave de autenticacao por codigo nao configurada."
        );
    }

    return crypto
        .createHmac("sha256", secret)
        .update(
            JSON.stringify([

                "eskimo-customer-email-code-v3",

                passwordVersion,

                String(customerId),

                issueId,

                code
            ])
        )
        .digest("hex");
}

function hashesMatch(first, second) {

    if (
        typeof first !== "string" ||
        typeof second !== "string" ||
        !/^[a-f0-9]{64}$/.test(first) ||
        !/^[a-f0-9]{64}$/.test(second)
    ) {

        return false;
    }

    return crypto.timingSafeEqual(

        Buffer.from(first, "hex"),

        Buffer.from(second, "hex")
    );
}

// =====================================
// RESPOSTAS
// =====================================

function result(status, code, message) {

    return {

        status,

        code,

        message
    };
}

function invalidCode() {

    return result(

        401,

        "LOGIN_CODE_INVALID",

        "Codigo invalido ou expirado."
    );
}

function attemptsExceeded() {

    return result(

        429,

        "LOGIN_CODE_ATTEMPTS_EXCEEDED",

        "Limite de tentativas atingido. Solicite outro codigo."
    );
}

// =====================================
// SERVICO
// =====================================

function createCustomerLoginCodeService({

    LoginCode,

    secret,

    deliver,

    now = Date.now,

    makeCode = generateCode,

    makeIssueId = crypto.randomUUID

}) {

    if (
        typeof secret !== "string" ||
        !secret.trim()
    ) {

        throw new Error(
            "Chave de autenticacao por codigo nao configurada."
        );
    }

    // Um identificador fixo por cliente para
    // os codigos de acesso por email.
    //
    // O indice unico de _id do MongoDB garante
    // que duas emissoes nao criem registros
    // distintos para o mesmo cliente.

    function scope(customer) {

        return {

            _id: customer._id,

            customer: customer._id,

            type: "email"
        };
    }

    // =================================
    // EMITIR NOVO CODIGO
    // =================================

    async function issue(customer) {

        if (!customer) {

            return result(

                404,

                "CUSTOMER_NOT_FOUND",

                "Cliente nao encontrado."
            );
        }

        if (!customer.active) {

            return result(

                403,

                "CUSTOMER_DISABLED",

                "Conta desativada."
            );
        }

        const timestamp = now();

        const issueId = makeIssueId();

        const code = makeCode();

        if (
            typeof code !== "string" ||
            !/^\d{6}$/.test(code)
        ) {

            throw new Error(
                "Gerador de codigo invalido."
            );
        }

        const codeHash = hashLoginCode({

            customerId: customer._id,

            passwordVersion: customer.passwordVersion ?? 0,

            issueId,

            code,

            secret
        });

        const expiresAt = new Date(
            timestamp + CODE_VALIDITY_MS
        );

        const resendAllowedAt = new Date(
            timestamp - RESEND_INTERVAL_MS
        );

        try {

            await LoginCode.findOneAndUpdate(

                {

                    ...scope(customer),

                    $or: [

                        {
                            issuedAt: {
                                $lte: resendAllowedAt
                            }
                        },

                        {
                            issuedAt: {
                                $exists: false
                            }
                        }
                    ]
                },

                {

                    $set: {

                        issueId,

                        codeHash,

                        expiresAt,

                        issuedAt: new Date(timestamp),

                        attempts: 0,

                        status: "active"
                    },

                    $unset: {

                        consumedAt: ""
                    }
                },

                {

                    upsert: true,

                    returnDocument: "after",

                    setDefaultsOnInsert: false,

                    runValidators: true
                }
            );

        } catch (error) {

            // A entrada do cliente ja existe,
            // mas ainda esta dentro do intervalo
            // minimo de reenvio.

            if (
                error.code === 11000 &&
                (
                    !error.keyPattern ||
                    error.keyPattern._id
                )
            ) {

                return result(

                    429,

                    "LOGIN_CODE_RESEND_COOLDOWN",

                    "Aguarde antes de solicitar outro codigo."
                );
            }

            throw error;
        }

        // =============================
        // ENVIAR CODIGO
        // =============================

        try {

            await deliver({

                customer,

                code,

                expiresAt
            });

        } catch {

            // Invalidar somente esta emissao.
            // Nunca invalidar um codigo mais novo.

            await LoginCode.updateOne(

                {

                    ...scope(customer),

                    issueId,

                    status: "active"
                },

                {

                    $set: {

                        status: "failed"
                    }
                }
            );

            return result(

                502,

                "LOGIN_CODE_DELIVERY_FAILED",

                "Nao foi possivel enviar o codigo."
            );
        }

        return {

            ...result(

                200,

                "LOGIN_CODE_SENT",

                "Codigo enviado por e-mail."
            ),

            expiresInSeconds:
                CODE_VALIDITY_MS / 1000,

            resendAfterSeconds:
                RESEND_INTERVAL_MS / 1000
        };
    }

    // =================================
    // VALIDAR E CONSUMIR CODIGO
    // =================================

    async function verify(customer, code) {

        if (!customer) {

            return invalidCode();
        }

        if (!customer.active) {

            return result(

                403,

                "CUSTOMER_DISABLED",

                "Conta desativada."
            );
        }

        if (
            typeof code !== "string" ||
            !/^\d{6}$/.test(code)
        ) {

            return result(

                400,

                "LOGIN_CODE_FORMAT_INVALID",

                "O codigo deve conter 6 numeros."
            );
        }

        const challenge =
            await LoginCode.findOne({

                ...scope(customer),

                status: "active",

                expiresAt: {
                    $gt: new Date(now())
                }
            });

        if (
            !challenge ||
            !challenge.issueId
        ) {

            return invalidCode();
        }

        if (
            challenge.attempts >= MAX_ATTEMPTS
        ) {

            return attemptsExceeded();
        }

        const receivedHash = hashLoginCode({

            customerId: customer._id,

            passwordVersion: customer.passwordVersion ?? 0,

            issueId: challenge.issueId,

            code,

            secret
        });

        const matches = hashesMatch(

            challenge.codeHash,

            receivedHash
        );

        // O filtro impede que a operacao seja
        // aplicada a uma emissao substituida,
        // expirada, consumida ou bloqueada.

        const filter = {

            ...scope(customer),

            issueId: challenge.issueId,

            status: "active",

            expiresAt: {
                $gt: new Date(now())
            },

            attempts: {
                $lt: MAX_ATTEMPTS
            }
        };

        // =============================
        // CODIGO INCORRETO
        // =============================

        if (!matches) {

            const updated =
                await LoginCode.findOneAndUpdate(

                    filter,

                    {

                        $inc: {

                            attempts: 1
                        }
                    },

                    {

                        returnDocument: "after"
                    }
                );

            if (
                updated &&
                updated.attempts >= MAX_ATTEMPTS
            ) {

                return attemptsExceeded();
            }

            return invalidCode();
        }

        // =============================
        // CONSUMO ATOMICO
        // =============================

        const consumed =
            await LoginCode.findOneAndUpdate(

                {

                    ...filter,

                    codeHash: receivedHash
                },

                {

                    $set: {

                        status: "consumed",

                        consumedAt: new Date(now())
                    }
                },

                {

                    returnDocument: "after"
                }
            );

        if (!consumed) {

            return invalidCode();
        }

        return {

            ...result(

                200,

                "LOGIN_CODE_VERIFIED",

                "Codigo confirmado."
            ),

            verified: true
        };
    }

    return {

        issue,

        verify
    };
}

module.exports = {

    CODE_VALIDITY_MS,

    RESEND_INTERVAL_MS,

    MAX_ATTEMPTS,

    generateCode,

    hashLoginCode,

    hashesMatch,

    createCustomerLoginCodeService
};

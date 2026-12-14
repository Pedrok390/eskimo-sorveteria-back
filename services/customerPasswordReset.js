"use strict";

const crypto = require("node:crypto");

const {
    isValidPassword
} = require("../utils/customerAuthValidation");

const GRANT_SECONDS = 600;

function hashGrant(token) {

    return crypto
        .createHash("sha256")
        .update(token)
        .digest("hex");
}

function createCustomerPasswordResetService({

    Client,

    codes,

    ResetGrant,

    hashPassword,

    now = Date.now,

    notifyPasswordChanged = async () => {}

}) {

    const genericResponse = {

        status: 202,

        message:
            "Se houver uma conta ativa para este e-mail, o código será enviado.",

        resendAfterSeconds: 60
    };

    function invalidGrant() {

        return {

            status: 401,

            code: "PASSWORD_RESET_GRANT_INVALID",

            message:
                "A autorização expirou ou é inválida. Solicite um novo código."
        };
    }

    // =================================
    // ETAPA 1 - SOLICITAR CODIGO
    // =================================

    async function request(email) {

        const customer = await Client.findOne({

            email,

            active: true
        });

        if (!customer) {

            return genericResponse;
        }

        const response =
            await codes.issue(customer);

        if (response.status === 502) {

            console.warn(
                "Falha no envio de código de recuperação."
            );
        }

        return genericResponse;
    }

    // =================================
    // ETAPA 2 - CONFIRMAR CODIGO
    // =================================

    async function verify({
        email,
        code
    }) {

        const customer = await Client.findOne({

            email,

            active: true
        });

        if (!customer) {

            return {

                status: 401,

                code: "PASSWORD_RESET_INVALID",

                message:
                    "Código inválido ou expirado."
            };
        }

        const verification =
            await codes.verify(customer, code);

        if (!verification.verified) {

            return {

                status: verification.status,

                code: verification.code,

                message: verification.message
            };
        }

        // O codigo original ja foi consumido.
        // Criar uma autorizacao independente
        // que nao permite login.

        const resetToken =
            crypto.randomBytes(32).toString("hex");

        await ResetGrant.create({

            _id: hashGrant(resetToken),

            customer: customer._id,

            passwordVersion:
                customer.passwordVersion ?? 0,

            expiresAt:
                new Date(now() + GRANT_SECONDS * 1000)
        });

        return {

            status: 200,

            code: "PASSWORD_RESET_CODE_VERIFIED",

            message:
                "Código confirmado. Crie sua nova senha.",

            resetToken,

            expiresInSeconds: GRANT_SECONDS
        };
    }

    // =================================
    // ETAPA 3 - CRIAR NOVA SENHA
    // =================================

    async function reset({

        email,

        resetToken,

        password,

        confirmation

    }) {

        if (

            typeof resetToken !== "string" ||

            !/^[a-f0-9]{64}$/.test(resetToken)

        ) {

            return invalidGrant();
        }

        if (!isValidPassword(password, true)) {

            return {

                status: 400,

                code: "PASSWORD_INVALID",

                message:
                    "A senha deve ter pelo menos 8 caracteres e no máximo 72 bytes."
            };
        }

        if (password !== confirmation) {

            return {

                status: 400,

                code: "PASSWORD_CONFIRMATION_MISMATCH",

                message:
                    "As senhas não coincidem."
            };
        }

        const customer = await Client.findOne({

            email,

            active: true
        });

        if (!customer) {

            return invalidGrant();
        }

        const version =
            customer.passwordVersion ?? 0;

        const grantFilter = {

            _id: hashGrant(resetToken),

            customer: customer._id,

            passwordVersion: version,

            expiresAt: {

                $gt: new Date(now())
            }
        };

        const existingGrant =
            await ResetGrant.findOne(grantFilter);

        if (!existingGrant) {

            return invalidGrant();
        }

        const passwordHash =
            await hashPassword(password);

        // Revalidar a expiracao depois
        // de calcular o hash bcrypt.

        grantFilter.expiresAt.$gt =
            new Date(now());

        // Consumir a autorizacao atomicamente.
        // Apenas uma requisicao pode prosseguir.

        const consumed =
            await ResetGrant.findOneAndDelete(
                grantFilter
            );

        if (!consumed) {

            return invalidGrant();
        }

        const versionFilter = version === 0

            ? {

                $or: [

                    { passwordVersion: 0 },

                    {
                        passwordVersion: {
                            $exists: false
                        }
                    }
                ]
            }

            : {

                passwordVersion: version
            };

        const updated = await Client.updateOne(

            {

                _id: customer._id,

                active: true,

                ...versionFilter
            },

            {

                $set: {

                    password: passwordHash
                },

                $inc: {

                    passwordVersion: 1
                }
            }
        );

        if (updated.modifiedCount !== 1) {

            return {

                status: 409,

                code: "PASSWORD_RESET_CONFLICT",

                message:
                    "Solicite um novo código de recuperação."
            };
        }

        // As demais autorizacoes vinculadas
        // a versao antiga perdem a validade.

        try {

            await notifyPasswordChanged(customer);

        } catch {

            console.warn(
                "Falha na notificação de senha alterada."
            );
        }

        // Nao emitir JWT.

        return {

            status: 200,

            code: "PASSWORD_RESET_COMPLETED",

            message:
                "Senha alterada com sucesso. Entre com sua nova senha."
        };
    }

    return {

        request,

        verify,

        reset
    };
}

module.exports = {

    GRANT_SECONDS,

    hashGrant,

    createCustomerPasswordResetService
};

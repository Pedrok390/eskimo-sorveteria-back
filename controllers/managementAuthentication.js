
"use strict";

const bcrypt = require("bcryptjs");

const User = require("../models/users");

const {

    normalizeEmail,

    validNewPassword,

    temporaryPasswordValid,
    matchesTemporaryPassword,
    versionQuery,
    issueSession,

    serializeUser

} = require("../services/auth/managementSession");

function createManagementAuthentication({

    userModel = User

} = {}) {

    async function login(req, res) {

        res.set("Cache-Control", "no-store");

        const email =
            normalizeEmail(req.body?.email);

        const password =
            req.body?.password;

        if (

            !email ||

            typeof password !== "string" ||

            !password ||

            Buffer.byteLength(password, "utf8") > 1024

        ) {

            return res.status(400).send({

                message: "E-mail e senha invalidos"
            });
        }

        try {

            // Compatibilidade com e-mails antigos
            // registrados com letras maiusculas.

            const matches = await userModel.find({

                email

            }).collation({

                locale: "en",

                strength: 2

            }).select(

                "+password +authVersion +temporaryPasswordExpiresAt +temporaryPasswordFormat +temporaryPasswordAttempts"

            ).limit(2);

            const user = matches.length === 1
                ? matches[0]
                : null;

            function denied() {
                return res.status(401).send({
                    message:
                        "Credenciais invalidas ou expiradas. Se necessario, recupere sua senha."
                });
            }

            if (!user || user.active !== true) {
                return denied();
            }

            if (user.mustChangePassword === true) {

                if (
                    user.temporaryPasswordFormat ===
                    "recovery_verified"
                ) {

                    return denied();
                }

                if (!temporaryPasswordValid(user)) {
                    return denied();
                }

                // Contabilizar cada tentativa antes
                // de verificar a credencial.

                const consumed =
                    await userModel.findOneAndUpdate({

                        _id: user._id,
                        role: user.role,
                        active: true,
                        mustChangePassword: true,

                        ...versionQuery(
                            "authVersion",
                            user.authVersion ?? 0
                        ),

                        temporaryPasswordExpiresAt: {
                            $gt: new Date()
                        },

                        $and: [{
                            $or: [
                                {
                                    temporaryPasswordAttempts: {
                                        $lt: 5
                                    }
                                },
                                {
                                    temporaryPasswordAttempts: {
                                        $exists: false
                                    }
                                }
                            ]
                        }]

                    }, {
                        $inc: {
                            temporaryPasswordAttempts: 1
                        }
                    }, {
                        returnDocument: "after"
                    }).select(
                        "+password +authVersion +temporaryPasswordExpiresAt +temporaryPasswordFormat"
                    );

                if (
                    !consumed ||
                    !await matchesTemporaryPassword(
                        password,
                        consumed
                    )
                ) {
                    return denied();
                }

                return res.send(issueSession(consumed));
            }

            if (!await bcrypt.compare(password, user.password)) {
                return denied();
            }

            return res.send(issueSession(user));

        } catch {

            return res.status(503).send({

                message: "Servico de acesso indisponivel"
            });
        }
    }

    function getCurrentUser(req, res) {

        res.set("Cache-Control", "no-store");

        return res.send(

            serializeUser(req.authenticatedUser)
        );
    }

    async function changeTemporaryPassword(req, res) {

        res.set("Cache-Control", "no-store");

        const newPassword =
            req.body?.newPassword;

        if (!validNewPassword(newPassword)) {

            return res.status(400).send({

                message:

                    "Utilize uma senha com pelo menos 12 caracteres e no maximo 72 bytes."
            });
        }

        try {

            const current =
                await userModel.findById(

                    req.user._id

                ).select(

                    "+password +authVersion +temporaryPasswordExpiresAt +temporaryPasswordFormat +temporaryPasswordAttempts"
                );

            if (

                !current ||

                current.active !== true ||

                current.role !== req.user.role ||

                current.authVersion !== req.user.authVersion ||

                !temporaryPasswordValid(current)

            ) {

                return res.status(403).send({

                    message: "Sessao de alteracao invalida"
                });
            }

            if (

                await matchesTemporaryPassword(newPassword, current)

            ) {

                return res.status(400).send({

                    message: "Escolha uma senha diferente da temporaria"
                });
            }

            const passwordHash =
                await bcrypt.hash(newPassword, 12);

            // Atualizacao condicional:
            // impede duas trocas simultaneas.

            const user =
                await userModel.findOneAndUpdate({

                    _id: current._id,

                    active: true,

                    role: current.role,

                    authVersion: current.authVersion,

                    mustChangePassword: true,

                    temporaryPasswordExpiresAt: {

                        $gt: new Date()
                    }

                }, {

                    $set: {

                        password: passwordHash,

                        mustChangePassword: false,

                        temporaryPasswordExpiresAt: null,

                        temporaryPasswordIssuedAt: null,
                        temporaryPasswordFormat: "legacy",
                        temporaryPasswordAttempts: 0,
                        passwordRecovery: null
                    },

                    $inc: {

                        authVersion: 1
                    }

                }, {

                    returnDocument: "after",

                    runValidators: true

                }).select("+authVersion");

            if (!user) {

                return res.status(409).send({

                    message:

                        "A credencial ja foi alterada ou expirou."
                });
            }

            return res.send(issueSession(user));

        } catch {

            return res.status(503).send({

                message:

                    "Nao foi possivel alterar a senha"
            });
        }
    }

    return {

        login,

        getCurrentUser,

        changeTemporaryPassword
    };
}

module.exports = {

    ...createManagementAuthentication(),

    createManagementAuthentication
};


"use strict";

const mongoose = require("mongoose");

const User = require("../models/users");

const {

    readToken,

    sessionAllowed

} = require("../services/auth/managementSession");

function createManagementAuth({

    purpose = "management",

    userModel = User

} = {}) {

    return async (req, res, next) => {

        res.setHeader("Cache-Control", "no-store");

        let payload;

        try {

            payload = readToken(
                req.headers.authorization
            );

        } catch {

            return res.status(401).send({

                message: "Token invalido ou expirado"
            });
        }

        if (

            !payload ||

            !mongoose.isValidObjectId(payload._id) ||

            !["owner", "employee"].includes(payload.role) ||

            (

                purpose === "management" &&

                payload.type !== undefined &&

                payload.type !== "management"
            ) ||

            (

                purpose === "password_change" &&

                payload.type !== "management_password_change"
            )

        ) {

            return res.status(403).send({

                code: "MANAGEMENT_ACCESS_DENIED",

                message: "Acesso nao autorizado"
            });
        }

        try {

            const user = await userModel.findById(

                payload._id

            ).select(

                "+authVersion +temporaryPasswordExpiresAt"
            );

            if (!sessionAllowed(user, payload, purpose)) {

                return res.status(403).send({

                    code:

                        user?.mustChangePassword === true

                            ? "PASSWORD_CHANGE_REQUIRED"

                            : "MANAGEMENT_ACCESS_DENIED",

                    message:
                        "Acesso nao autorizado"
                });
            }

            req.user = {

                ...payload,

                role: user.role
            };

            req.authenticatedUser = user;

            return next();

        } catch {

            return res.status(503).send({

                message:
                    "Servico de autenticacao indisponivel"
            });
        }
    };
}

module.exports = createManagementAuth();

module.exports.createManagementAuth =
    createManagementAuth;

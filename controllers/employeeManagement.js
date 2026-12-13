
"use strict";

const mongoose = require("mongoose");

const User = require("../models/users");
const Store = require("../models/stores");

const {

    serializeUser

} = require("../services/auth/managementSession");

async function ownedStores(req) {

    if (

        req.authenticatedUser?.role !== "owner" ||

        req.authenticatedUser.active !== true

    ) {

        return [];
    }

    const filter = {

        owners: req.authenticatedUser._id,

        active: true
    };

    const storeId = req.query?.storeId;

    if (storeId !== undefined) {

        if (

            typeof storeId !== "string" ||

            !mongoose.isValidObjectId(storeId)

        ) {

            return [];
        }

        filter._id = storeId;
    }

    return Store.find(filter)
        .select("_id")
        .lean();
}

async function getEmployees(req, res) {

    res.set("Cache-Control", "no-store");

    try {

        const stores = await ownedStores(req);

        if (req.query?.storeId && !stores.length) {

            return res.status(403).send({

                message: "Unidade nao autorizada"
            });
        }

        const users = await User.find({

            role: "employee",

            store: {

                $in: stores.map(store => store._id)
            }

        }).select(
            "+temporaryPasswordExpiresAt +temporaryPasswordAttempts"
        ).sort({

            name: 1,
            _id: 1

        }).lean();

        return res.send(users.map(serializeUser));

    } catch {

        return res.status(503).send({

            message: "Nao foi possivel consultar funcionarios"
        });
    }
}

function changeEmployeeAccess(active) {

    return async (req, res) => {

        res.set("Cache-Control", "no-store");

        if (!mongoose.isValidObjectId(req.params.userId)) {

            return res.status(400).send({

                message: "Funcionario invalido"
            });
        }

        try {

            const stores = await ownedStores(req);

            const filter = {

                _id: req.params.userId,

                role: "employee",

                store: {

                    $in: stores.map(store => store._id)
                }
            };

            let user = await User.findOneAndUpdate({

                ...filter,

                active: { $ne: active }

            }, {

                $set: { active },

                $inc: { authVersion: 1 }

            }, {

                returnDocument: "after",

                runValidators: true
            });

            if (!user) {

                user = await User.findOne({

                    ...filter,

                    active
                });
            }

            if (!user) {

                return res.status(404).send({

                    message: "Funcionario nao encontrado"
                });
            }

            return res.send(serializeUser(user));

        } catch {

            return res.status(503).send({

                message: "Nao foi possivel alterar o acesso"
            });
        }
    };
}

const {

    createEmployeeInvitationService

} = require("../services/auth/employeeInvitations");

const invitations =
    createEmployeeInvitationService();

function invitationError(res, error) {

    const responses = {

        EMPLOYEE_INPUT_INVALID: [

            400,

            "Dados do funcionario invalidos"
        ],

        EMPLOYEE_PERMISSION_DENIED: [

            403,

            "Unidade nao autorizada"
        ],

        EMPLOYEE_NOT_FOUND: [

            404,

            "Funcionario ativo nao encontrado"
        ],

        EMPLOYEE_EMAIL_ALREADY_EXISTS: [

            409,

            "Ja existe um usuario com esse e-mail"
        ],

        EMPLOYEE_INVITATION_CONFLICT: [

            409,

            "O acesso do funcionario foi alterado. Atualize a pagina."
        ],

        EMPLOYEE_INVITATION_BUSY: [

            409,

            "Ja existe um envio em andamento"
        ],

        EMPLOYEE_EMAIL_DISABLED: [

            503,

            "Envio de convites indisponivel neste ambiente"
        ],

        EMPLOYEE_EMAIL_CONFIGURATION_INVALID: [

            503,

            "Servico de e-mail nao configurado"
        ]
    };

    const [status, message] =

        responses[error.code] ||

        [

            503,

            "Nao foi possivel concluir a operacao"
        ];

    return res.status(status).send({

        code: responses[error.code]

            ? error.code

            : "EMPLOYEE_OPERATION_FAILED",

        message
    });
}

async function createEmployee(req, res) {

    res.set("Cache-Control", "no-store");

    try {

        const result = await invitations.createEmployee({

            actor: req.authenticatedUser,

            input: req.body
        });

        return res.status(201).send({

            ...result,

            message:

                result.emailSent

                    ? "Funcionario cadastrado e convite enviado"

                    : "Funcionario cadastrado, mas o envio falhou. Solicite uma nova senha."
        });

    } catch (error) {

        return invitationError(res, error);
    }
}

async function resetTemporaryPassword(req, res) {

    res.set("Cache-Control", "no-store");

    if (

        !req.body ||

        Object.keys(req.body).some(

            key => key !== "storeId"
        )

    ) {

        return res.status(400).send({

            message: "Dados invalidos"
        });
    }

    try {

        const result =
            await invitations.resetTemporaryPassword({

                actor: req.authenticatedUser,

                userId: req.params.userId,

                storeId: req.body.storeId
            });

        return res.send({

            ...result,

            message:

                result.emailSent

                    ? "Nova senha temporaria enviada"

                    : "Envio falhou. A credencial permanece bloqueada."
        });

    } catch (error) {

        return invitationError(res, error);
    }
}

async function updateEmployee(req, res) {

    res.set("Cache-Control", "no-store");

    try {

        const result =
            await invitations.updateEmployee({

                actor: req.authenticatedUser,

                userId: req.params.userId,

                input: req.body
            });

        return res.send({

            ...result,

            message: !result.emailChanged

                ? "Dados do funcionario atualizados"

                : result.emailSent

                    ? "E-mail atualizado e nova senha enviada"

                    : "E-mail atualizado, mas o envio falhou. Solicite uma nova senha."
        });

    } catch (error) {

        return invitationError(res, error);
    }
}

module.exports = {

    updateEmployee,

    getEmployees,

    createEmployee,

    resetTemporaryPassword,

    disableEmployee: changeEmployeeAccess(false),

    enableEmployee: changeEmployeeAccess(true)
};

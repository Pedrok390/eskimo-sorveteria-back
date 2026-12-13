
"use strict";

const {
    createEmployeeRecoveryService
} = require("../services/auth/employeeRecovery");

const service =
    createEmployeeRecoveryService();

async function requestRecovery(req, res) {

    res.set("Cache-Control", "no-store");

    try {
        await service.requestRecovery(
            req.body?.email
        );
    } catch {
        // Nao revelar existencia de contas,
        // configuracao ou falhas do provedor.
    }

    return res.status(202).send({
        message:
            "Se o e-mail estiver cadastrado e autorizado, voce recebera um codigo de recuperacao."
    });
}

async function verifyRecovery(req, res) {

    res.set("Cache-Control", "no-store");

    try {
        const result = await service.verifyRecovery(
            req.body?.email,
            req.body?.code
        );

        return res.send(result);

    } catch {
        return res.status(401).send({
            code: "RECOVERY_CODE_INVALID",
            message:
                "Codigo invalido, expirado ou limite de tentativas atingido."
        });
    }
}

module.exports = {
    requestRecovery,
    verifyRecovery
};


const mongoose = require("mongoose");

const PaymentTerminal = require(
    "../models/paymentTerminals"
);

const TERMINAL_METHODS = [
    "pix",
    "credit",
    "debit",
    "voucher"
];

// =====================================
// CAMPOS EDITÁVEIS
// =====================================

const EDITABLE_FIELDS = [
    "name",
    "operator",
    "serialNumber",
    "supportedMethods",
    "feeSettings",
    "active"
];

// =====================================
// VALIDAÇÕES
// =====================================

function invalidData(message) {

    const error = new Error(message);

    error.statusCode = 400;

    throw error;
}

function validateInput(body) {

    if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body)
    ) {
        invalidData("Dados inválidos");
    }

    for (const field of Object.keys(body)) {

        if (!EDITABLE_FIELDS.includes(field)) {
            invalidData(`Campo não permitido: ${field}`);
        }
    }

    for (const field of ["name", "operator"]) {

        if (
            Object.hasOwn(body, field) &&
            (
                typeof body[field] !== "string" ||
                !body[field].trim()
            )
        ) {
            invalidData(`Campo inválido: ${field}`);
        }
    }

    if (
        Object.hasOwn(body, "serialNumber") &&
        body.serialNumber !== null &&
        typeof body.serialNumber !== "string"
    ) {
        invalidData("Número de série inválido");
    }

    if (
        Object.hasOwn(body, "active") &&
        typeof body.active !== "boolean"
    ) {
        invalidData("Status inválido");
    }

    if (Object.hasOwn(body, "supportedMethods")) {

        const methods = body.supportedMethods;

        if (
            !Array.isArray(methods) ||
            methods.length === 0 ||
            !methods.every(
                method => TERMINAL_METHODS.includes(method)
            ) ||
            new Set(methods).size !== methods.length
        ) {
            invalidData("Formas de pagamento inválidas");
        }
    }

    if (Object.hasOwn(body, "feeSettings")) {

        const settings = body.feeSettings;

        if (
            !settings ||
            typeof settings !== "object" ||
            typeof settings.enabled !== "boolean" ||
            !Array.isArray(settings.rules) ||
            settings.rules.length > 27 ||
            Object.keys(settings).some(
                key => !["enabled", "rules"].includes(key)
            )
        ) {
            invalidData("Configuração de taxas inválida");
        }

        for (const rule of settings.rules) {

            if (
                !rule ||
                typeof rule !== "object" ||
                Object.keys(rule).some(
                    key => ![
                        "method",
                        "installments",
                        "percentage"
                    ].includes(key)
                ) ||
                !TERMINAL_METHODS.includes(rule.method) ||
                typeof rule.percentage !== "number" ||
                !Number.isFinite(rule.percentage) ||
                rule.percentage < 0 ||
                rule.percentage > 100 ||
                Math.abs(
                    rule.percentage * 100 -
                    Math.round(rule.percentage * 100)
                ) >= 0.000001
            ) {
                invalidData("Regra de taxa inválida");
            }

            if (rule.method === "credit") {

                if (
                    !Number.isSafeInteger(rule.installments) ||
                    rule.installments < 1 ||
                    rule.installments > 24
                ) {
                    invalidData(
                        "Informe a quantidade de parcelas"
                    );
                }

            } else if (rule.installments != null) {

                invalidData(
                    "Parcelamento permitido apenas no crédito"
                );
            }
        }
    }
}

// =====================================
// VALIDAR CONFIGURAÇÃO COMPLETA
// =====================================

function validateTerminalConfiguration(terminal) {

    const methods = terminal.supportedMethods;

    const rules = terminal.feeSettings?.rules || [];

    const registeredRules = new Set();

    for (const rule of rules) {

        if (!methods.includes(rule.method)) {

            invalidData(
                "A taxa deve pertencer a uma " +
                "forma de pagamento habilitada"
            );
        }

        const key =
            `${rule.method}:${rule.installments ?? 0}`;

        if (registeredRules.has(key)) {

            invalidData(
                "Existem regras de taxas duplicadas"
            );
        }

        registeredRules.add(key);
    }
}

// =====================================
// TRATAR ERROS DO MONGODB
// =====================================

function handleError(error, res, next) {

    if (error.code === 11000) {

        return res.status(409).send({
            message:
                "Já existe uma maquininha com esse nome"
        });
    }

    if (error.name === "VersionError") {

        return res.status(409).send({
            message:
                "A maquininha foi alterada por outro usuário. " +
                "Atualize os dados e tente novamente."
        });
    }

    if (error.name === "ValidationError") {

        return res.status(400).send({
            message: "Dados da maquininha inválidos"
        });
    }

    return next(error);
}

// =====================================
// LISTAR MAQUININHAS
// =====================================

module.exports.getPaymentTerminals = async (
    req,
    res,
    next
) => {

    try {

        const isOwner =
            req.currentUser.role === "owner";

        const filter = {
            store: req.store._id
        };

        if (!isOwner) {
            filter.active = true;
        }

        let query = PaymentTerminal
            .find(filter)
            .sort({
                active: -1,
                name: 1
            });

        // Funcionários não recebem as taxas.

        if (!isOwner) {

            query = query.select(
                "name operator supportedMethods " +
                "processingMode active"
            );
        }

        const terminals = await query;

        return res.send(terminals);

    } catch (error) {

        return next(error);
    }
};

// =====================================
// CADASTRAR MAQUININHA
// =====================================

module.exports.createPaymentTerminal = async (
    req,
    res,
    next
) => {

    try {

        validateInput(req.body);

        const terminal = new PaymentTerminal({

            store: req.store._id,

            name: req.body.name,

            operator: req.body.operator,

            serialNumber:
                req.body.serialNumber,

            supportedMethods:
                req.body.supportedMethods,

            feeSettings:
                req.body.feeSettings,

            active:
                req.body.active ?? true,

            processingMode: "manual"
        });

        validateTerminalConfiguration(terminal);

        await terminal.save();

        return res.status(201).send(terminal);

    } catch (error) {

        return handleError(error, res, next);
    }
};

// =====================================
// EDITAR MAQUININHA
// =====================================

module.exports.updatePaymentTerminal = async (
    req,
    res,
    next
) => {

    try {

        const { terminalId } = req.params;

        if (!mongoose.isValidObjectId(terminalId)) {

            return res.status(400).send({
                message: "ID da maquininha inválido"
            });
        }

        validateInput(req.body);

        const terminal = await PaymentTerminal.findOne({

            _id: terminalId,

            store: req.store._id
        });

        if (!terminal) {

            return res.status(404).send({
                message: "Maquininha não encontrada"
            });
        }

        for (const field of EDITABLE_FIELDS) {

            if (Object.hasOwn(req.body, field)) {

                terminal.set(
                    field,
                    req.body[field]
                );
            }
        }

        validateTerminalConfiguration(terminal);

        await terminal.save();

        return res.send(terminal);

    } catch (error) {

        return handleError(error, res, next);
    }
};

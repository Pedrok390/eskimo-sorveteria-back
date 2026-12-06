const mongoose = require("mongoose");

const CashRegister = require("../../models/cash/cashRegister");
const CashSession = require("../../models/cash/cashSessions");
const CashRegisterSettings = require("../../models/cash/cashRegisterSettings");
const Store = require("../../models/stores");
const User = require("../../models/users");

const BANKNOTES = [5000, 2000, 1000, 500, 200];

function fail(message, statusCode = 400) {
    const error = new Error(message);
    error.statusCode = statusCode;
    throw error;
}

function handleError(error, res, next) {
    if (error.statusCode) {
        return res.status(error.statusCode).json({
            message: error.message
        });
    }

    if (error.code === 11000) {
        return res.status(409).json({
            message: "Já existe um caixa com esse código nesta unidade"
        });
    }

    if (
        error.name === "ValidationError" ||
        error.name === "CastError"
    ) {
        return res.status(400).json({
            message: "Dados do caixa inválidos"
        });
    }

    return next(error);
}

// =====================================
// CADASTRAR CAIXA
// =====================================

async function createCashRegister(req, res, next) {
    try {
        const { storeId, name, code } = req.body || {};

        if (!mongoose.isValidObjectId(storeId)) {
            fail("ID da loja inválido");
        }

        if (
            typeof name !== "string" ||
            !name.trim() ||
            typeof code !== "string" ||
            !code.trim()
        ) {
            fail("Nome e código do caixa são obrigatórios");
        }

        const user = await User.findById(req.user?._id);

        if (!user || !user.active || user.role !== "owner") {
            fail(
                "Somente proprietários podem cadastrar caixas",
                403
            );
        }

        const store = await Store.findOne({
            _id: storeId,
            active: true,
            owners: user._id
        });

        if (!store) {
            fail("Você não tem acesso a esta unidade", 403);
        }

        const normalizedCode = code.trim().toUpperCase();

        const existing = await CashRegister.findOne({
            store: store._id,
            code: normalizedCode
        });

        if (existing) {
            fail(
                "Este código já pertence a um caixa, inclusive arquivado",
                409
            );
        }

        const cashRegister = await CashRegister.create({
            store: store._id,
            name: name.trim(),
            code: normalizedCode,
            active: true
        });

        return res.status(201).json({
            message: "Caixa cadastrado com sucesso",
            cashRegister
        });

    } catch (error) {
        return handleError(error, res, next);
    }
}

// =====================================
// LISTAR CAIXAS ATIVOS
// =====================================

async function listCashRegisters(req, res, next) {
    try {
        const cashRegisters = await CashRegister.find({
            store: req.store._id,
            active: true
        }).sort({ name: 1 });

        res.set("Cache-Control", "no-store");

        return res.json({ cashRegisters });

    } catch (error) {
        return handleError(error, res, next);
    }
}

// =====================================
// SERIALIZAR CONFIGURAÇÕES
// =====================================

function serializeSettings(register, settings) {
    const quantities = new Map(
        (settings?.defaultBanknotes || []).map(item => [
            Math.round(item.value * 100),
            item.quantity
        ])
    );

    return {
        cashRegisterId: String(register._id),
        cashRegisterName: register.name,
        storeId: String(register.store),
        configured: Boolean(settings),

        defaultBanknotes: BANKNOTES.map(value => ({
            value,
            quantity: quantities.get(value) ?? 0
        })),

        coinOpeningMode:
            settings?.coinOpeningMode || "previous_closing",

        allowOpeningAdjustments:
            settings?.allowOpeningAdjustments ?? true,

        updatedAt: settings?.updatedAt || null
    };
}

// =====================================
// CONSULTAR CONFIGURAÇÕES
// =====================================

async function getCashRegisterSettings(req, res, next) {
    try {
        const settings = await CashRegisterSettings.findOne({
            cashRegister: req.cashRegister._id
        });

        res.set("Cache-Control", "no-store");

        return res.json({
            settings: serializeSettings(
                req.cashRegister,
                settings
            )
        });

    } catch (error) {
        return handleError(error, res, next);
    }
}

// =====================================
// SALVAR CONFIGURAÇÕES DE TROCO
// =====================================

async function updateCashRegisterSettings(req, res, next) {
    try {
        const { defaultBanknotes } = req.body || {};

        if (
            !Array.isArray(defaultBanknotes) ||
            defaultBanknotes.length !== BANKNOTES.length
        ) {
            fail("Informe todas as denominações de notas");
        }

        const values = new Set();

        for (const item of defaultBanknotes) {
            if (
                !item ||
                !BANKNOTES.includes(item.value) ||
                values.has(item.value) ||
                !Number.isSafeInteger(item.quantity) ||
                item.quantity < 0 ||
                item.quantity > 100000
            ) {
                fail("Contagem de notas inválida");
            }

            values.add(item.value);
        }

        const settings = await CashRegisterSettings.findOneAndUpdate(
            {
                cashRegister: req.cashRegister._id
            },
            {
                $set: {
                    defaultBanknotes: defaultBanknotes.map(item => ({
                        value: item.value / 100,
                        quantity: item.quantity
                    }))
                }
            },
            {
                upsert: true,
                new: true,
                runValidators: true,
                setDefaultsOnInsert: true
            }
        );

        return res.json({
            message: "Configurações salvas com sucesso",
            settings: serializeSettings(
                req.cashRegister,
                settings
            )
        });

    } catch (error) {
        return handleError(error, res, next);
    }
}

// =====================================
// EXCLUIR CAIXA LOGICAMENTE
// =====================================

async function deleteCashRegister(req, res, next) {
    let session;

    try {
        if (req.currentUser?.role !== "owner") {
            fail(
                "Somente proprietários podem excluir caixas",
                403
            );
        }

        session = await mongoose.startSession();

        await session.withTransaction(async () => {

            // Confirmar novamente a autorização.

            const owner = await User.findOne({
                _id: req.currentUser._id,
                role: "owner",
                active: true
            }).session(session);

            const store = owner
                ? await Store.findOne({
                    _id: req.store._id,
                    active: true,
                    owners: owner._id
                }).session(session)
                : null;

            if (!store) {
                fail("Você não possui acesso a esta unidade", 403);
            }

            // A alteração do terminal também funciona
            // como proteção contra abertura simultânea.

            const register = await CashRegister.findOneAndUpdate(
                {
                    _id: req.cashRegister._id,
                    store: store._id,
                    active: true
                },
                {
                    $set: {
                        active: false
                    }
                },
                {
                    new: true,
                    session,
                    runValidators: true
                }
            );

            if (!register) {
                fail("Caixa não encontrado ou já excluído", 404);
            }

            const openSession = await CashSession.exists({
                cashRegister: register._id,
                status: "open"
            }).session(session);

            if (openSession) {
                // Lançar o erro cancela toda a transação,
                // inclusive a alteração de active.

                fail(
                    "Feche o caixa antes de excluí-lo",
                    409
                );
            }

            // Nenhum documento de sessão, configuração,
            // movimento ou venda será removido.
        });

        return res.json({
            message: "Caixa excluído com sucesso. Histórico preservado."
        });

    } catch (error) {
        return handleError(error, res, next);

    } finally {
        if (session) {
            await session.endSession();
        }
    }
}

module.exports = {
    createCashRegister,
    listCashRegisters,
    getCashRegisterSettings,
    updateCashRegisterSettings,
    deleteCashRegister
};
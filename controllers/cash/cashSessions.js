const mongoose = require("mongoose");

const CashRegister = require("../../models/cash/cashRegister");
const CashRegisterSettings = require("../../models/cash/cashRegisterSettings");
const CashSession = require("../../models/cash/cashSessions");

const calculateCashCount = require("../../utils/cash/calculateCashCount");

const {
    BANKNOTES,
    COINS
} = calculateCashCount;

let openSessionIndexPromise;

// =====================================
// GARANTIR ÍNDICE DE SESSÃO ABERTA
// =====================================

function ensureOpenSessionIndex() {
    if (!openSessionIndexPromise) {
        openSessionIndexPromise = CashSession.collection
            .createIndex(
                { cashRegister: 1 },
                {
                    unique: true,
                    partialFilterExpression: {
                        status: "open"
                    }
                }
            )
            .catch(error => {
                openSessionIndexPromise = null;
                throw error;
            });
    }

    return openSessionIndexPromise;
}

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
            message: "Este caixa já possui uma sessão aberta"
        });
    }

    if (
        error.name === "CastError" ||
        error.name === "ValidationError"
    ) {
        return res.status(400).json({
            message: "Dados de abertura inválidos"
        });
    }

    return next(error);
}

// =====================================
// SERIALIZAR CAIXA E SESSÃO
// =====================================

function serializeRegister(register) {
    return {
        id: String(register._id),
        name: register.name,
        code: register.code,
        store: String(register.store)
    };
}

function serializeSession(session) {
    return {
        _id: String(session._id),
        store: String(session.store),
        cashRegister: String(session.cashRegister),
        status: session.status,
        openedAt: session.openedAt,

        openedBy: session.openedBy
            ? {
                _id: String(session.openedBy._id),
                name: session.openedBy.name || "Operador"
            }
            : null,

        openingCount: session.openingCount
    };
}

// =====================================
// LOCALIZAR SESSÃO ABERTA
// =====================================

async function findOpenSession(register) {
    return CashSession.findOne({
        store: register.store,
        cashRegister: register._id,
        status: "open"
    })
        .populate("openedBy", "name")
        .lean();
}

// =====================================
// SUGERIR CONTAGEM INICIAL
// =====================================

async function buildOpeningPreview(register) {
    const settings = await CashRegisterSettings.findOne({
        cashRegister: register._id
    }).lean();

    const defaultBanknotes = new Map(
        (settings?.defaultBanknotes || []).map(item => [
            Math.round(item.value * 100),
            item.quantity
        ])
    );

    const banknotes = BANKNOTES.map(value => ({
        value,
        quantity: defaultBanknotes.get(value) ?? 0
    }));

    let previousCoins = new Map();

    if (settings?.coinOpeningMode !== "zero") {
        const previousSession = await CashSession.findOne({
            store: register.store,
            cashRegister: register._id,
            status: "closed"
        })
            .sort({ closedAt: -1 })
            .lean();

        previousCoins = new Map(
            (previousSession?.closingCount?.denominations || [])
                .filter(item => COINS.includes(item.value))
                .map(item => [
                    item.value,
                    item.quantity
                ])
        );
    }

    const coins = COINS.map(value => ({
        value,
        quantity: previousCoins.get(value) ?? 0
    }));

    const denominations = [
        ...banknotes,
        ...coins
    ];

    return {
        denominations,
        total: calculateCashCount(denominations)
    };
}

// =====================================
// CONSULTAR ESTADO DO CAIXA
// =====================================

async function getRegisterState(req, res, next) {
    try {
        const register = req.cashRegister;
        const openSession = await findOpenSession(register);

        res.set("Cache-Control", "no-store");

        if (openSession) {
            return res.json({
                cashRegister: serializeRegister(register),
                status: "open",
                cashSession: serializeSession(openSession),
                openingPreview: null
            });
        }

        const preview = await buildOpeningPreview(register);

        return res.json({
            cashRegister: serializeRegister(register),
            status: "closed",
            cashSession: null,
            openingPreview: preview
        });

    } catch (error) {
        return handleError(error, res, next);
    }
}

// =====================================
// CONSULTAR SUGESTÃO DE ABERTURA
// =====================================

async function getOpeningPreview(req, res, next) {
    try {
        const register = req.cashRegister;

        const openSession = await findOpenSession(register);

        if (openSession) {
            fail("Este caixa já possui uma sessão aberta", 409);
        }

        const preview = await buildOpeningPreview(register);

        res.set("Cache-Control", "no-store");

        return res.json({
            cashRegister: serializeRegister(register),
            ...preview
        });

    } catch (error) {
        return handleError(error, res, next);
    }
}

// =====================================
// ABRIR CAIXA
// =====================================

async function openCashSession(req, res, next) {
    let session;
    let openedSession;

    try {
        const { denominations } = req.body || {};

        let total;

        try {
            total = calculateCashCount(denominations);
        } catch (error) {
            fail(error.message);
        }

        const normalized = denominations.map(item => ({
            value: item.value,
            quantity: item.quantity
        }));

        await ensureOpenSessionIndex();

        session = await mongoose.startSession();

        await session.withTransaction(async () => {

            // Atualizar o mesmo documento utilizado
            // pela operação de exclusão de caixa.

            const register = await CashRegister.findOneAndUpdate(
                {
                    _id: req.cashRegister._id,
                    store: req.store._id,
                    active: true
                },
                {
                    $inc: {
                        __v: 1
                    }
                },
                {
                    new: true,
                    session
                }
            );

            if (!register) {
                fail(
                    "Este caixa foi excluído ou está indisponível",
                    409
                );
            }

            const existingSession = await CashSession.exists({
                cashRegister: register._id,
                status: "open"
            }).session(session);

            if (existingSession) {
                fail("Este caixa já possui uma sessão aberta", 409);
            }

            const cashSession = new CashSession({
                store: register.store,
                cashRegister: register._id,
                status: "open",

                openedBy: req.currentUser._id,

                openedAt: new Date(),

                openingCount: {
                    denominations: normalized,
                    total
                }
            });

            await cashSession.save({ session });

            openedSession = {
                _id: String(cashSession._id),
                store: String(cashSession.store),
                cashRegister: String(cashSession.cashRegister),
                status: cashSession.status,
                openedAt: cashSession.openedAt,

                openedBy: {
                    _id: String(req.currentUser._id),
                    name: req.currentUser.name || "Operador"
                },

                openingCount: cashSession.openingCount
            };
        });

        return res.status(201).json({
            message: "Caixa aberto com sucesso",
            cashSession: openedSession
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
    getRegisterState,
    getOpeningPreview,
    openCashSession
};
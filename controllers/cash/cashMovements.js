
const mongoose = require("mongoose");

const CashSession = require("../../models/cash/cashSessions");
const CashMovement = require("../../models/cash/cashMovements");
const CashRegister = require("../../models/cash/cashRegister");

const PdvSale = require("../../models/cash/pdvSales");

const PdvSaleCancellation = require(
    "../../models/cash/pdvSaleCancellations"
);

const User = require("../../models/users");
const Store = require("../../models/stores");

// =====================================
// CONFIGURAÇÕES
// =====================================

const MAX_AMOUNT = 100000000;

const TRANSACTION_OPTIONS = {
    readConcern: {
        level: "snapshot"
    },

    writeConcern: {
        w: "majority"
    }
};

let indexPromise = null;

// =====================================
// FUNÇÕES AUXILIARES
// =====================================

function fail(message, statusCode = 400) {
    throw Object.assign(
        new Error(message),
        { statusCode }
    );
}

function sameId(first, second) {
    return String(first) === String(second);
}

function validId(value) {
    return typeof value === "string" &&
        /^[a-f0-9]{24}$/i.test(value);
}

function validAmount(value) {
    return Number.isSafeInteger(value) &&
        value >= 0;
}

function addAmounts(first, second) {
    const result = first + second;

    if (!Number.isSafeInteger(result)) {
        fail(
            "Limite de cálculo financeiro excedido.",
            409
        );
    }

    return result;
}

function ensureIndexes() {
    if (!indexPromise) {
        indexPromise = CashMovement
            .createIndexes()
            .catch(error => {
                indexPromise = null;
                throw error;
            });
    }

    return indexPromise;
}

function handleError(error, res) {
    if (error.statusCode) {
        return res.status(
            error.statusCode
        ).json({
            message: error.message
        });
    }

    if (error.code === 11000) {
        return res.status(409).json({
            message:
                "Operação concorrente. Consulte novamente a movimentação."
        });
    }

    console.error(
        "[CASH MOVEMENTS]",
        error.name,
        error.code || "",
        error.message
    );

    return res.status(503).json({
        message:
            "Não foi possível confirmar a operação de caixa. Consulte o histórico antes de repetir."
    });
}

// =====================================
// VALIDAR REQUISIÇÃO
// =====================================

function normalizeInput(body) {
    if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body)
    ) {
        fail("Dados da movimentação inválidos.");
    }

    const allowedFields = [
        "requestId",
        "type",
        "amount",
        "reason"
    ];

    if (
        Object.keys(body).some(
            key => !allowedFields.includes(key)
        )
    ) {
        fail("Campos não permitidos.");
    }

    const requestId =
        typeof body.requestId === "string"
            ? body.requestId.trim().toLowerCase()
            : "";

    if (
        !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(requestId)
    ) {
        fail(
            "Identificador da movimentação inválido."
        );
    }

    if (
        !["withdrawal", "supply"].includes(
            body.type
        )
    ) {
        fail(
            "Tipo de movimentação inválido."
        );
    }

    if (
        !validAmount(body.amount) ||
        body.amount === 0 ||
        body.amount > MAX_AMOUNT
    ) {
        fail(
            "Informe um valor positivo e válido em centavos."
        );
    }

    const reason =
        typeof body.reason === "string"
            ? body.reason.trim()
            : "";

    if (
        reason.length < 3 ||
        reason.length > 500
    ) {
        fail(
            "Informe um motivo entre 3 e 500 caracteres."
        );
    }

    return {
        requestId,

        type: body.type,

        amount: body.amount,

        reason
    };
}

// =====================================
// CONFERIR AUTORIZAÇÃO
// =====================================

async function verifyAccess(
    req,
    session
) {
    const user = await User.findOne({
        _id: req.currentUser._id,

        active: true
    })
        .select("name role store active")
        .session(session)
        .lean();

    const store = await Store.findOne({
        _id: req.store._id,

        active: true
    })
        .select("owners active")
        .session(session)
        .lean();

    const register = await CashRegister.findOne({
        _id: req.cashRegister._id,

        store: req.store._id,

        active: true
    })
        .session(session)
        .lean();

    const allowed = user && store && (
        (
            user.role === "owner" &&
            store.owners?.some(
                id => sameId(id, user._id)
            )
        ) ||
        (
            user.role === "employee" &&
            sameId(user.store, store._id)
        )
    );

    if (!allowed || !register) {
        fail(
            "Usuário ou caixa sem acesso à unidade.",
            403
        );
    }

    return user;
}

// =====================================
// VALIDAR ORIGEM DOS REGISTROS
// =====================================

function belongsToSession(
    record,
    cashSession
) {
    return (
        sameId(
            record.store,
            cashSession.store
        ) &&

        sameId(
            record.cashRegister,
            cashSession.cashRegister
        ) &&

        sameId(
            record.cashSession,
            cashSession._id
        )
    );
}

// =====================================
// CALCULAR SALDO FÍSICO ESPERADO
// =====================================

async function calculateSessionCash(
    cashSession,
    session
) {
    const openingCash =
        cashSession.openingCount?.total;

    if (!validAmount(openingCash)) {
        fail(
            "A contagem de abertura do caixa está inconsistente.",
            409
        );
    }

    const sales = await PdvSale.find({
        cashSession: cashSession._id
    })
        .select(
            "store cashRegister cashSession order " +
            "environment status totalInCents " +
            "cashReceivedInCents cashChangeInCents " +
            "cashNetInCents"
        )
        .session(session)
        .lean();

    const cancellations =
        await PdvSaleCancellation.find({
            cashSession: cashSession._id
        })
            .select(
                "store cashRegister cashSession pdvSale " +
                "order environment schemaVersion " +
                "refundMethod refundInCents " +
                "cashRefundInCents electronicRefundInCents " +
                "refundConfirmed"
            )
            .session(session)
            .lean();

    const movements = await CashMovement.find({
        cashSession: cashSession._id
    })
        .sort({
            createdAt: -1,
            _id: -1
        })
        .session(session)
        .lean();

    let cashSales = 0;
    let cashRefunds = 0;
    let supplies = 0;
    let withdrawals = 0;

    const salesById = new Map();

    // =====================================
    // VENDAS EM DINHEIRO
    // =====================================

    for (const sale of sales) {

        if (
            !belongsToSession(
                sale,
                cashSession
            ) ||

            sale.environment !== "test" ||

            sale.status !== "completed" ||

            !validAmount(sale.totalInCents) ||

            !validAmount(sale.cashReceivedInCents) ||

            !validAmount(sale.cashChangeInCents) ||

            !validAmount(sale.cashNetInCents) ||

            sale.cashReceivedInCents -
                sale.cashChangeInCents !==
                sale.cashNetInCents ||

            sale.cashNetInCents >
                sale.totalInCents
        ) {
            fail(
                "Existe uma venda com valores de caixa inconsistentes.",
                409
            );
        }

        cashSales = addAmounts(
            cashSales,
            sale.cashNetInCents
        );

        salesById.set(
            String(sale._id),
            sale
        );
    }

    // =====================================
    // ESTORNOS EM DINHEIRO
    // =====================================

    const cancelledSales = new Set();

    for (const cancellation of cancellations) {

        const originalSale =
            salesById.get(
                String(cancellation.pdvSale)
            );

        if (
            !belongsToSession(
                cancellation,
                cashSession
            ) ||

            !originalSale ||

            !sameId(
                originalSale.order,
                cancellation.order
            ) ||

            cancellation.environment !== "test" ||

            cancellation.refundConfirmed !== true ||

            cancellation.refundInCents !==
                originalSale.totalInCents ||

            cancelledSales.has(
                String(cancellation.pdvSale)
            )
        ) {
            fail(
                "Existe um cancelamento que precisa ser conferido.",
                409
            );
        }

        const legacyCash =
            (cancellation.schemaVersion ?? 1) === 1 &&
            cancellation.refundMethod === "cash";

        const cashRefund =
            cancellation.cashRefundInCents ??
            (
                legacyCash
                    ? cancellation.refundInCents
                    : null
            );

        const electronicRefund =
            cancellation.electronicRefundInCents ??
            (
                legacyCash
                    ? 0
                    : null
            );

        if (
            !validAmount(cashRefund) ||

            !validAmount(electronicRefund) ||

            cashRefund !==
                originalSale.cashNetInCents ||

            addAmounts(
                cashRefund,
                electronicRefund
            ) !== cancellation.refundInCents
        ) {
            fail(
                "O valor do estorno em dinheiro está inconsistente.",
                409
            );
        }

        cashRefunds = addAmounts(
            cashRefunds,
            cashRefund
        );

        cancelledSales.add(
            String(cancellation.pdvSale)
        );
    }

    // =====================================
    // SANGRIAS E SUPRIMENTOS
    // =====================================

    let legacyMovements = 0;

    for (const movement of movements) {

        if (
            !belongsToSession(
                movement,
                cashSession
            ) ||

            (
                movement.environment != null &&
                movement.environment !== "test"
            ) ||

            !validAmount(movement.amount) ||

            movement.amount === 0 ||

            !["withdrawal", "supply"].includes(
                movement.type
            )
        ) {
            fail(
                "Existe uma movimentação de caixa inconsistente.",
                409
            );
        }

        if (!movement.environment) {
            legacyMovements += 1;
        }

        if (movement.type === "supply") {
            supplies = addAmounts(
                supplies,
                movement.amount
            );
        } else {
            withdrawals = addAmounts(
                withdrawals,
                movement.amount
            );
        }
    }

    let expectedCash = openingCash;

    expectedCash = addAmounts(
        expectedCash,
        cashSales
    );

    expectedCash = addAmounts(
        expectedCash,
        supplies
    );

    expectedCash = addAmounts(
        expectedCash,
        -withdrawals
    );

    expectedCash = addAmounts(
        expectedCash,
        -cashRefunds
    );

    return {
        summary: {
            openingCashInCents: openingCash,

            cashSalesInCents: cashSales,

            cashRefundsInCents: cashRefunds,

            suppliesInCents: supplies,

            withdrawalsInCents: withdrawals,

            expectedCashInCents: expectedCash,

            movementCount: movements.length,

            legacyMovementCount: legacyMovements
        },

        movements
    };
}

// =====================================
// SERIALIZAR MOVIMENTAÇÃO
// =====================================

function serializeMovement(
    movement,
    fallbackName = null
) {
    return {
        _id: String(movement._id),

        requestId:
            movement.requestId || null,

        storeId:
            String(movement.store),

        cashRegisterId:
            String(movement.cashRegister),

        cashSessionId:
            String(movement.cashSession),

        environment:
            movement.environment || null,

        type:
            movement.type,

        amountInCents:
            movement.amount,

        reason:
            movement.reason,

        performedBy: {
            _id: String(movement.performedBy),

            name:
                movement.operatorName ||
                fallbackName ||
                null
        },

        expectedCashBefore:
            movement.expectedCashBefore ?? null,

        expectedCashAfter:
            movement.expectedCashAfter ?? null,

        createdAt:
            movement.createdAt
    };
}

// =====================================
// CONSULTAR MOVIMENTAÇÕES DA SESSÃO
// =====================================

async function getCashMovements(req, res) {

    res.set("Cache-Control", "no-store");

    try {

        const { cashSessionId } = req.params;

        if (!validId(cashSessionId)) {
            fail(
                "ID da sessão de caixa inválido."
            );
        }

        const result =
            await mongoose.connection.transaction(
                async session => {

                    await verifyAccess(req, session);

                    const cashSession =
                        await CashSession.findOne({
                            _id: cashSessionId,

                            store: req.store._id,

                            cashRegister:
                                req.cashRegister._id
                        })
                            .session(session)
                            .lean();

                    if (!cashSession) {
                        fail(
                            "Sessão de caixa não localizada.",
                            404
                        );
                    }

                    const {
                        summary,
                        movements
                    } = await calculateSessionCash(
                        cashSession,
                        session
                    );

                    // Retornar os 50 registros mais recentes.
                    // O cálculo financeiro considera todos.

                    const recentMovements =
                        movements.slice(0, 50);

                    const operatorIds =
                        recentMovements
                            .filter(item =>
                                !item.operatorName
                            )
                            .map(item =>
                                item.performedBy
                            );

                    const operators =
                        await User.find({
                            _id: {
                                $in: operatorIds
                            }
                        })
                            .select("name")
                            .session(session)
                            .lean();

                    const names = new Map(
                        operators.map(operator => [
                            String(operator._id),
                            operator.name
                        ])
                    );

                    return {
                        cashRegister: {
                            _id:
                                String(
                                    req.cashRegister._id
                                ),

                            name:
                                req.cashRegister.name
                        },

                        cashSession: {
                            _id:
                                String(
                                    cashSession._id
                                ),

                            status:
                                cashSession.status,

                            openedAt:
                                cashSession.openedAt
                        },

                        environment: "test",

                        summary,

                        movements:
                            recentMovements.map(
                                movement =>
                                    serializeMovement(
                                        movement,
                                        names.get(
                                            String(
                                                movement.performedBy
                                            )
                                        )
                                    )
                            ),

                        hasMore:
                            movements.length > 50
                    };
                },

                TRANSACTION_OPTIONS
            );

        return res.json(result);

    } catch (error) {
        return handleError(error, res);
    }
}

// =====================================
// CONFERIR REQUISIÇÃO REPETIDA
// =====================================

function verifyRepeatedMovement(
    existing,
    req,
    input,
    user
) {
    if (
        !sameId(
            existing.cashRegister,
            req.cashRegister._id
        ) ||

        !sameId(
            existing.cashSession,
            req.params.cashSessionId
        ) ||

        !sameId(
            existing.performedBy,
            user._id
        ) ||

        existing.environment !== "test" ||

        existing.type !== input.type ||

        existing.amount !== input.amount ||

        existing.reason !== input.reason
    ) {
        fail(
            "O identificador já foi utilizado em outra movimentação.",
            409
        );
    }
}

// =====================================
// REGISTRAR SANGRIA OU SUPRIMENTO
// =====================================

async function createCashMovement(req, res) {

    res.set("Cache-Control", "no-store");

    try {

        const { cashSessionId } = req.params;

        if (!validId(cashSessionId)) {
            fail(
                "ID da sessão de caixa inválido."
            );
        }

        const input = normalizeInput(req.body);

        await ensureIndexes();

        const result =
            await mongoose.connection.transaction(
                async session => {

                    const user =
                        await verifyAccess(
                            req,
                            session
                        );

                    // Recuperar uma operação já registrada,
                    // inclusive se a sessão tiver sido encerrada.

                    const existing =
                        await CashMovement.findOne({
                            store: req.store._id,

                            requestId:
                                input.requestId
                        })
                            .session(session)
                            .lean();

                    if (existing) {

                        verifyRepeatedMovement(
                            existing,
                            req,
                            input,
                            user
                        );

                        return {
                            alreadyRegistered: true,

                            movement:
                                serializeMovement(
                                    existing,
                                    user.name
                                )
                        };
                    }

                    // =====================================
                    // BLOQUEAR SESSÃO ABERTA
                    // =====================================

                    const cashSession =
                        await CashSession.findOneAndUpdate(
                            {
                                _id: cashSessionId,

                                store: req.store._id,

                                cashRegister:
                                    req.cashRegister._id,

                                status: "open"
                            },
                            {
                                $inc: {
                                    __v: 1
                                }
                            },
                            {
                                new: true,

                                session,

                                timestamps: false
                            }
                        )
                            .lean();

                    if (!cashSession) {
                        fail(
                            "A sessão de caixa está encerrada ou indisponível.",
                            409
                        );
                    }

                    // =====================================
                    // CONFERIR SALDO
                    // =====================================

                    const { summary } =
                        await calculateSessionCash(
                            cashSession,
                            session
                        );

                    const expectedCashBefore =
                        summary.expectedCashInCents;

                    if (
                        input.type === "withdrawal" &&
                        input.amount >
                            expectedCashBefore
                    ) {
                        fail(
                            "O valor da sangria supera o saldo esperado do caixa.",
                            409
                        );
                    }

                    const expectedCashAfter =
                        addAmounts(
                            expectedCashBefore,

                            input.type === "supply"
                                ? input.amount
                                : -input.amount
                        );

                    // =====================================
                    // REGISTRAR MOVIMENTAÇÃO
                    // =====================================

                    const [movement] =
                        await CashMovement.create(
                            [
                                {
                                    store:
                                        cashSession.store,

                                    cashRegister:
                                        cashSession.cashRegister,

                                    cashSession:
                                        cashSession._id,

                                    requestId:
                                        input.requestId,

                                    environment:
                                        "test",

                                    type:
                                        input.type,

                                    amount:
                                        input.amount,

                                    reason:
                                        input.reason,

                                    performedBy:
                                        user._id,

                                    operatorName:
                                        user.name ||
                                        null,

                                    expectedCashBefore,

                                    expectedCashAfter
                                }
                            ],
                            {
                                session
                            }
                        );

                    return {
                        alreadyRegistered: false,

                        movement:
                            serializeMovement(
                                movement,
                                user.name
                            ),

                        summary: {
                            ...summary,

                            suppliesInCents:
                                addAmounts(
                                    summary.suppliesInCents,

                                    input.type === "supply"
                                        ? input.amount
                                        : 0
                                ),

                            withdrawalsInCents:
                                addAmounts(
                                    summary.withdrawalsInCents,

                                    input.type === "withdrawal"
                                        ? input.amount
                                        : 0
                                ),

                            expectedCashInCents:
                                expectedCashAfter,

                            movementCount:
                                summary.movementCount + 1
                        }
                    };
                },

                TRANSACTION_OPTIONS
            );

        return res.status(
            result.alreadyRegistered
                ? 200
                : 201
        ).json({
            message: result.alreadyRegistered
                ? "Movimentação já registrada."
                : input.type === "withdrawal"
                    ? "Sangria registrada com sucesso."
                    : "Suprimento registrado com sucesso.",

            ...result
        });

    } catch (error) {
        return handleError(error, res);
    }
}

// =====================================
// EXPORTAR CONTROLLERS
// =====================================

module.exports = {
    getCashMovements,
    createCashMovement
};

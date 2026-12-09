
const mongoose = require("mongoose");

const CashClosing = require(
    "../../models/cash/cashClosings"
);

const CashGroupClosing = require(
    "../../models/cash/cashGroupClosings"
);

const CashSession = require(
    "../../models/cash/cashSessions"
);

const CashRegister = require(
    "../../models/cash/cashRegister"
);

const User = require("../../models/users");
const Store = require("../../models/stores");

// =====================================
// CONFIGURAÇÕES
// =====================================

const TIME_ZONE = "America/Sao_Paulo";

const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;
const MAX_PAGE = 10000;

const MAX_MIXED_RECORDS = 10000;

const DAY_MS = 86400000;

const METHODS = [
    "pix",
    "credit",
    "debit",
    "voucher"
];

const MODES = [
    "individual",
    "group",
    "all"
];

const SALES_FIELDS = [
    "totalSales",
    "validSales",
    "cancelledSales",
    "grossInCents",
    "refundedInCents",
    "netInCents"
];

const TOTAL_FIELDS = [
    "expectedInCents",
    "countedInCents",
    "differenceInCents"
];

const TRANSACTION_OPTIONS = {
    readConcern: {
        level: "snapshot"
    },

    writeConcern: {
        w: "majority"
    }
};

const DATE_FORMATTER = new Intl.DateTimeFormat(
    "en-CA",
    {
        timeZone: TIME_ZONE,
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    }
);

// =====================================
// FUNÇÕES AUXILIARES
// =====================================

function fail(message, statusCode = 400) {
    throw Object.assign(
        new Error(message),
        { statusCode }
    );
}

function validId(value) {
    return (
        typeof value === "string" &&
        /^[a-f0-9]{24}$/i.test(value)
    );
}

function sameId(first, second) {
    return String(first) === String(second);
}

function integer(value) {
    return Number.isSafeInteger(value);
}

function nonnegative(value) {
    return integer(value) && value >= 0;
}

function sum(records, getValue) {
    let total = 0;

    for (const record of records) {
        const value = getValue(record);

        if (!integer(value)) {
            fail(
                "Valor financeiro inválido no histórico.",
                409
            );
        }

        total += value;

        if (!integer(total)) {
            fail(
                "Limite de cálculo financeiro excedido.",
                409
            );
        }
    }

    return total;
}

function validTimestamp(value) {
    return Boolean(
        value &&
        Number.isFinite(
            new Date(value).getTime()
        )
    );
}

// =====================================
// TRATAMENTO DE DATAS
// =====================================

function validDate(value) {
    if (
        typeof value !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(value)
    ) {
        return false;
    }

    const date = new Date(
        `${value}T00:00:00.000Z`
    );

    return (
        Number.isFinite(date.getTime()) &&

        date.toISOString().slice(0, 10) === value &&

        value >= "1900-01-01" &&

        value <= "9998-12-31"
    );
}

function localDate(timestamp) {
    const parts = Object.fromEntries(
        DATE_FORMATTER
            .formatToParts(new Date(timestamp))
            .filter(part =>
                part.type !== "literal"
            )
            .map(part => [
                part.type,
                part.value
            ])
    );

    return (
        `${parts.year}-` +
        `${parts.month}-` +
        `${parts.day}`
    );
}

function findDayStart(date) {
    const utc = new Date(
        `${date}T00:00:00.000Z`
    ).getTime();

    let low = utc - DAY_MS;
    let high = utc + DAY_MS;

    while (low < high) {
        const middle = Math.floor(
            (low + high) / 2
        );

        if (localDate(middle) < date) {
            low = middle + 1;

        } else {
            high = middle;
        }
    }

    return new Date(low);
}

function getDateInterval(date) {
    if (!validDate(date)) {
        fail(
            "Informe uma data válida no formato AAAA-MM-DD."
        );
    }

    const utc = new Date(
        `${date}T00:00:00.000Z`
    );

    const nextDate = new Date(
        utc.getTime() + DAY_MS
    ).toISOString().slice(0, 10);

    return {
        start: findDayStart(date),

        end: findDayStart(nextDate)
    };
}

// =====================================
// VALIDAR FILTROS E PAGINAÇÃO
// =====================================

function parsePositiveInteger(
    value,
    fallback,
    max
) {
    if (value === undefined) {
        return fallback;
    }

    if (
        typeof value !== "string" ||
        !/^\d+$/.test(value)
    ) {
        fail(
            "Parâmetro de paginação inválido."
        );
    }

    const number = Number(value);

    if (
        !integer(number) ||
        number < 1 ||
        number > max
    ) {
        fail(
            "Limite de paginação inválido."
        );
    }

    return number;
}

function normalizeQuery(query) {
    const date =
        query.date === undefined
            ? localDate(Date.now())
            : query.date;

    const interval =
        getDateInterval(date);

    const closingMode =
        query.closingMode === undefined
            ? "individual"
            : query.closingMode;

    if (!MODES.includes(closingMode)) {
        fail(
            "Modalidade de fechamento inválida."
        );
    }

    const cashRegisterId =
        query.cashRegisterId;

    if (
        cashRegisterId !== undefined &&
        !validId(cashRegisterId)
    ) {
        fail(
            "Identificador de terminal inválido."
        );
    }

    const page = parsePositiveInteger(
        query.page,
        1,
        MAX_PAGE
    );

    const limit = parsePositiveInteger(
        query.limit,
        DEFAULT_LIMIT,
        MAX_LIMIT
    );

    const skip = (page - 1) * limit;

    // Limitar o volume da consulta combinada.
    // As consultas individuais e coletivas
    // isoladas mantêm a paginação anterior.

    if (
        closingMode === "all" &&
        skip + limit > MAX_MIXED_RECORDS
    ) {
        fail(
            "Limite da consulta combinada excedido. Selecione uma modalidade de fechamento."
        );
    }

    return {
        date,
        interval,
        closingMode,

        cashRegisterId:
            cashRegisterId
                ? cashRegisterId.toLowerCase()
                : null,

        page,
        limit,
        skip
    };
}

// =====================================
// VALIDAR ACESSO À UNIDADE
// =====================================

async function verifyAccess(req, session) {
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
        .select("name code owners")
        .session(session)
        .lean();

    const authorized = user && store && (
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

    if (!authorized) {
        fail(
            "Usuário sem acesso à unidade.",
            403
        );
    }

    return store;
}

// =====================================
// CONSULTAR SESSÕES E TERMINAIS
// =====================================

async function loadRelated(
    records,
    storeId,
    session
) {
    const sessionIds = [
        ...new Set(
            records.map(item =>
                String(item.cashSession)
            )
        )
    ];

    const registerIds = [
        ...new Set(
            records.map(item =>
                String(item.cashRegister)
            )
        )
    ];

    const sessions = await CashSession.find({
        _id: {
            $in: sessionIds
        },

        store: storeId
    })
        .select(
            "store cashRegister status " +
            "openedAt openedBy closedAt closedBy " +
            "expectedCash cashDifference " +
            "closingCount.total"
        )
        .session(session)
        .lean();

    // Incluir terminais desativados.

    const registers = await CashRegister.find({
        _id: {
            $in: registerIds
        },

        store: storeId
    })
        .select("name code active store")
        .session(session)
        .lean();

    return {
        sessions: new Map(
            sessions.map(item => [
                String(item._id),
                item
            ])
        ),

        registers: new Map(
            registers.map(item => [
                String(item._id),
                item
            ])
        )
    };
}

// =====================================
// VALIDAR SESSÃO ENCERRADA
// =====================================

function validateSession(record, session) {
    if (
        !session ||

        session.status !== "closed" ||

        !sameId(
            record.cashSession,
            session._id
        ) ||

        !sameId(
            record.store,
            session.store
        ) ||

        !sameId(
            record.cashRegister,
            session.cashRegister
        ) ||

        !sameId(
            record.closedBy,
            session.closedBy
        ) ||

        !validTimestamp(record.closedAt) ||

        !validTimestamp(session.closedAt) ||

        new Date(record.closedAt).getTime() !==
            new Date(session.closedAt).getTime() ||

        record.cash?.expectedInCents !==
            session.expectedCash ||

        record.cash?.countedInCents !==
            session.closingCount?.total ||

        record.cash?.differenceInCents !==
            session.cashDifference
    ) {
        fail(
            "Existe um fechamento inconsistente com sua sessão de caixa.",
            409
        );
    }
}

// =====================================
// VALIDAR TOTAIS FINANCEIROS
// =====================================

function validateTotals(
    record,
    { allowNegativeExpected = false } = {}
) {
    return Boolean(
        record &&

        integer(record.expectedInCents) &&

        (
            allowNegativeExpected ||
            record.expectedInCents >= 0
        ) &&

        integer(record.countedInCents) &&

        integer(record.differenceInCents) &&

        integer(
            record.countedInCents -
            record.expectedInCents
        ) &&

        record.countedInCents -
            record.expectedInCents ===
            record.differenceInCents
    );
}

function validateSales(sales) {
    return Boolean(
        sales &&

        SALES_FIELDS.every(
            field => nonnegative(sales[field])
        ) &&

        sales.validSales +
            sales.cancelledSales ===
            sales.totalSales &&

        sales.grossInCents -
            sales.refundedInCents ===
            sales.netInCents
    );
}

// =====================================
// RESUMO FINANCEIRO COMPARTILHADO
// =====================================

// Utilizado tanto nos fechamentos
// individuais quanto nos coletivos.

function summarizeFinancial(record) {
    const cash = record.cash;

    const electronic = record.electronic;

    const sales =
        record.financialSnapshot?.sales;

    if (
        !validateTotals(
            cash,
            { allowNegativeExpected: true }
        ) ||

        !nonnegative(cash.countedInCents) ||

        !validateTotals(electronic) ||

        !Array.isArray(electronic.terminals) ||

        !validateSales(sales)
    ) {
        fail(
            "Os totais financeiros do fechamento estão inconsistentes.",
            409
        );
    }

    const terminalIds = new Set();

    let electronicDifferenceCount = 0;

    for (const terminal of electronic.terminals) {
        if (
            !validateTotals(terminal) ||

            !Array.isArray(terminal.methods) ||

            terminal.methods.length !==
                METHODS.length
        ) {
            fail(
                "Conferência de maquininha inconsistente.",
                409
            );
        }

        const terminalId =
            terminal.terminalId
                ? String(terminal.terminalId)
                : "without-terminal";

        if (terminalIds.has(terminalId)) {
            fail(
                "Maquininha duplicada no fechamento.",
                409
            );
        }

        terminalIds.add(terminalId);

        for (const methodName of METHODS) {
            const matches = terminal.methods.filter(
                item =>
                    item?.method === methodName
            );

            if (
                matches.length !== 1 ||

                !validateTotals(matches[0])
            ) {
                fail(
                    "Forma de pagamento inconsistente.",
                    409
                );
            }

            if (matches[0].differenceInCents !== 0) {
                electronicDifferenceCount += 1;
            }
        }

        for (const field of TOTAL_FIELDS) {
            if (
                sum(
                    terminal.methods,

                    method => method[field]
                ) !== terminal[field]
            ) {
                fail(
                    "Total da maquininha inconsistente.",
                    409
                );
            }
        }
    }

    for (const field of TOTAL_FIELDS) {
        if (
            sum(
                electronic.terminals,

                terminal => terminal[field]
            ) !== electronic[field]
        ) {
            fail(
                "Total eletrônico inconsistente.",
                409
            );
        }
    }

    return {
        cash: {
            expectedInCents:
                cash.expectedInCents,

            countedInCents:
                cash.countedInCents,

            differenceInCents:
                cash.differenceInCents
        },

        electronic: {
            expectedInCents:
                electronic.expectedInCents,

            countedInCents:
                electronic.countedInCents,

            differenceInCents:
                electronic.differenceInCents,

            terminalCount:
                electronic.terminals.length,

            differenceCount:
                electronicDifferenceCount
        },

        sales,

        hasDifferences:
            cash.differenceInCents !== 0 ||

            electronicDifferenceCount > 0
    };
}

// =====================================
// IDENTIFICAÇÃO DO TERMINAL
// =====================================

function serializeRegister(
    record,
    register,
    historicalName = null,
    historicalCode = null
) {
    const id = String(record.cashRegister);

    return {
        _id: id,

        name:
            historicalName ||

            register?.name ||

            `Terminal #${id.slice(-8).toUpperCase()}`,

        code:
            historicalCode ||
            register?.code ||
            null,

        active:
            register
                ? register.active === true
                : null,

        nameSource:
            historicalName
                ? "snapshot"

                : register
                    ? "current"
                    : "identifier"
    };
}

// =====================================
// IDENTIFICAÇÃO COMPARTILHADA
// =====================================

function serializeBase(record) {
    return {
        closingId:
            String(record._id),

        storeId:
            String(record.store),

        environment:
            record.environment,

        closingMode:
            record.closingMode,

        status: "closed",

        closedAt:
            record.closedAt,

        closedBy: {
            _id:
                String(record.closedBy),

            name:
                record.operatorName
        },

        hasDifferenceReason:
            Boolean(record.differenceReason),

        hasClosingNotes:
            Boolean(record.closingNotes)
    };
}

// =====================================
// HISTÓRICO INDIVIDUAL
// =====================================

function serializeIndividual(
    record,
    related
) {
    const cashSession =
        related.sessions.get(
            String(record.cashSession)
        );

    const register =
        related.registers.get(
            String(record.cashRegister)
        );

    validateSession(
        record,
        cashSession
    );

    return {
        ...serializeBase(record),

        cashRegisterId:
            String(record.cashRegister),

        cashSessionId:
            String(record.cashSession),

        cashRegister:
            serializeRegister(
                record,
                register
            ),

        openedAt:
            cashSession.openedAt,

        ...summarizeFinancial(record)
    };
}

// =====================================
// HISTÓRICO EM GRUPO
// =====================================

function serializeGroup(
    record,
    related
) {
    if (
        record.closingMode !== "group" ||

        !Array.isArray(record.sessions) ||

        !record.sessions.length ||

        typeof record.requestId !== "string"
    ) {
        fail(
            "Registro de fechamento em grupo inválido.",
            409
        );
    }

    const financial =
        summarizeFinancial(record);

    const sessionIds = new Set();

    const registerIds = new Set();

    const sessions = record.sessions.map(item => {
        const cashSessionId =
            String(item.cashSessionId);

        const cashRegisterId =
            String(item.cashRegisterId);

        if (
            !validId(cashSessionId) ||

            !validId(cashRegisterId) ||

            sessionIds.has(cashSessionId) ||

            registerIds.has(cashRegisterId) ||

            !validateTotals(
                item.cash,
                { allowNegativeExpected: true }
            ) ||

            !nonnegative(
                item.cash.countedInCents
            ) ||

            !validateSales(
                item.financialSnapshot?.sales
            )
        ) {
            fail(
                "Sessão integrante do grupo inconsistente.",
                409
            );
        }

        sessionIds.add(cashSessionId);

        registerIds.add(cashRegisterId);

        const cashSession =
            related.sessions.get(
                cashSessionId
            );

        const register =
            related.registers.get(
                cashRegisterId
            );

        validateSession(
            {
                store: record.store,

                cashSession:
                    item.cashSessionId,

                cashRegister:
                    item.cashRegisterId,

                closedBy:
                    record.closedBy,

                closedAt:
                    record.closedAt,

                cash:
                    item.cash
            },

            cashSession
        );

        return {
            cashSessionId,
            cashRegisterId,

            cashRegister:
                serializeRegister(
                    {
                        cashRegister:
                            item.cashRegisterId
                    },

                    register,

                    item.cashRegisterName,

                    item.cashRegisterCode
                ),

            openedAt:
                cashSession.openedAt,

            cash: {
                expectedInCents:
                    item.cash.expectedInCents,

                countedInCents:
                    item.cash.countedInCents,

                differenceInCents:
                    item.cash.differenceInCents
            }
        };
    });

    // Conferir se o dinheiro consolidado
    // corresponde às gavetas individuais.

    for (const field of TOTAL_FIELDS) {
        if (
            sum(
                sessions,

                item => item.cash[field]
            ) !== record.cash[field]
        ) {
            fail(
                "Total de dinheiro do grupo inconsistente.",
                409
            );
        }
    }

    // Conferir os totais de vendas
    // sem somar duas vezes as maquininhas.

    for (const field of SALES_FIELDS) {
        if (
            sum(
                record.sessions,

                item =>
                    item.financialSnapshot.sales[field]
            ) !== financial.sales[field]
        ) {
            fail(
                "Total de vendas do grupo inconsistente.",
                409
            );
        }
    }

    // Uma falta de um caixa pode compensar
    // uma sobra de outro. O fechamento ainda
    // deve ser identificado com diferenças.

    const cashDifferenceCount =
        sessions.filter(
            item =>
                item.cash.differenceInCents !== 0
        ).length;

    const hasDifferences =
        cashDifferenceCount > 0 ||

        financial.electronic.differenceCount > 0;

    if (
        record.hasDifferences !== hasDifferences
    ) {
        fail(
            "Resultado da conferência do grupo inconsistente.",
            409
        );
    }

    return {
        ...serializeBase(record),

        ...financial,

        groupClosingId:
            String(record._id),

        requestId:
            record.requestId,

        storeName:
            record.storeName,

        sessionCount:
            sessions.length,

        sessions,

        cashDifferenceCount,

        hasDifferences
    };
}

// =====================================
// FILTROS COMPARTILHADOS
// =====================================

function buildFilters(
    storeId,
    filters
) {
    const base = {
        store: storeId,

        environment: "test",

        closedAt: {
            $gte: filters.interval.start,
            $lt: filters.interval.end
        }
    };

    const individual = {
        ...base,

        closingMode: "individual"
    };

    const group = {
        ...base,

        closingMode: "group"
    };

    if (filters.cashRegisterId) {
        individual.cashRegister =
            filters.cashRegisterId;

        group["sessions.cashRegisterId"] =
            filters.cashRegisterId;
    }

    return {
        individual,
        group
    };
}

// =====================================
// CONSULTAR UMA MODALIDADE
// =====================================

async function loadSingleMode(
    model,
    filter,
    filters,
    session
) {
    const total =
        await model.countDocuments(
            filter
        ).session(session);

    const records =
        await model.find(filter)
            .sort({
                closedAt: -1,
                _id: -1
            })
            .skip(filters.skip)
            .limit(filters.limit)
            .session(session)
            .lean();

    return {
        total,
        records
    };
}

// =====================================
// CONSULTAR AMBAS AS MODALIDADES
// =====================================

// Primeiro consultar somente os IDs e datas.
// Depois carregar os documentos completos
// pertencentes à página selecionada.
//
// Evita carregar todos os detalhes financeiros
// de todas as sessões para combinar históricos.

async function loadMixedHistory(
    queries,
    filters,
    session
) {
    const individualCount =
        await CashClosing.countDocuments(
            queries.individual
        ).session(session);

    const groupCount =
        await CashGroupClosing.countDocuments(
            queries.group
        ).session(session);

    const total =
        individualCount + groupCount;

    const requested =
        filters.skip + filters.limit;

    const individuals =
        await CashClosing.find(
            queries.individual
        )
            .select("_id closedAt")
            .sort({
                closedAt: -1,
                _id: -1
            })
            .limit(requested)
            .session(session)
            .lean();

    const groups =
        await CashGroupClosing.find(
            queries.group
        )
            .select("_id closedAt")
            .sort({
                closedAt: -1,
                _id: -1
            })
            .limit(requested)
            .session(session)
            .lean();

    const ordered = [
        ...individuals.map(item => ({
            ...item,
            closingMode: "individual"
        })),

        ...groups.map(item => ({
            ...item,
            closingMode: "group"
        }))
    ].sort((first, second) => {

        const dateDifference =
            new Date(second.closedAt).getTime() -

            new Date(first.closedAt).getTime();

        return (
            dateDifference ||

            String(second._id).localeCompare(
                String(first._id)
            ) ||

            first.closingMode.localeCompare(
                second.closingMode
            )
        );
    });

    const selected = ordered.slice(
        filters.skip,
        requested
    );

    const individualIds =
        selected.filter(
            item => item.closingMode === "individual"
        ).map(item => item._id);

    const groupIds =
        selected.filter(
            item => item.closingMode === "group"
        ).map(item => item._id);

    const individualRecords =
        await CashClosing.find({
            ...queries.individual,

            _id: {
                $in: individualIds
            }
        })
            .session(session)
            .lean();

    const groupRecords =
        await CashGroupClosing.find({
            ...queries.group,

            _id: {
                $in: groupIds
            }
        })
            .session(session)
            .lean();

    const map = new Map(
        [
            ...individualRecords,
            ...groupRecords
        ].map(item => [
            `${item.closingMode}:${item._id}`,
            item
        ])
    );

    const records = selected.map(item => {
        const key =
            `${item.closingMode}:${item._id}`;

        const record = map.get(key);

        if (!record) {
            fail(
                "Registro do histórico não localizado.",
                409
            );
        }

        return record;
    });

    return {
        total,
        records
    };
}

// =====================================
// CARREGAR HISTÓRICO
// =====================================

async function loadHistory(
    storeId,
    filters,
    session
) {
    const queries =
        buildFilters(storeId, filters);

    if (filters.closingMode === "all") {
        return loadMixedHistory(
            queries,
            filters,
            session
        );
    }

    if (filters.closingMode === "group") {
        return loadSingleMode(
            CashGroupClosing,
            queries.group,
            filters,
            session
        );
    }

    // Preservar a validação original
    // da consulta individual.

    if (filters.cashRegisterId) {
        const register =
            await CashRegister.findOne({
                _id: filters.cashRegisterId,

                store: storeId
            })
                .select("_id")
                .session(session)
                .lean();

        if (!register) {
            fail(
                "Terminal não localizado nesta unidade.",
                404
            );
        }
    }

    return loadSingleMode(
        CashClosing,
        queries.individual,
        filters,
        session
    );
}

// =====================================
// PREPARAR REGISTROS RELACIONADOS
// =====================================

function getSessionReferences(records) {
    return records.flatMap(record => {

        if (record.closingMode !== "group") {
            return [{
                cashSession:
                    record.cashSession,

                cashRegister:
                    record.cashRegister
            }];
        }

        if (!Array.isArray(record.sessions)) {
            fail(
                "Sessões do grupo indisponíveis.",
                409
            );
        }

        return record.sessions.map(item => ({
            cashSession:
                item.cashSessionId,

            cashRegister:
                item.cashRegisterId
        }));
    });
}

// =====================================
// TRATAMENTO DE ERROS
// =====================================

function handleError(res, error) {
    if (error.statusCode) {
        return res.status(
            error.statusCode
        ).json({
            message: error.message
        });
    }

    console.error(
        "[CASH CLOSING HISTORY]",

        error.name,

        error.code || "",

        error.message
    );

    return res.status(503).json({
        message:
            "Não foi possível consultar o histórico de fechamentos."
    });
}

// =====================================
// CONTROLLER — HISTÓRICO
// =====================================

async function getClosingHistory(req, res) {
    res.set(
        "Cache-Control",
        "no-store"
    );

    try {
        const filters =
            normalizeQuery(req.query);

        const result =
            await mongoose.connection.transaction(
                async session => {

                    const store =
                        await verifyAccess(
                            req,
                            session
                        );

                    const {
                        total,
                        records
                    } = await loadHistory(
                        store._id,
                        filters,
                        session
                    );

                    const references =
                        getSessionReferences(
                            records
                        );

                    const related =
                        await loadRelated(
                            references,
                            store._id,
                            session
                        );

                    const closings = records.map(
                        record =>

                            record.closingMode === "group"

                                ? serializeGroup(
                                    record,
                                    related
                                )

                                : serializeIndividual(
                                    record,
                                    related
                                )
                    );

                    return {
                        environment: "test",

                        timeZone: TIME_ZONE,

                        date: filters.date,

                        interval: {
                            start:
                                filters.interval.start,

                            end:
                                filters.interval.end
                        },

                        store: {
                            _id:
                                String(store._id),

                            name:
                                store.name
                        },

                        filters: {
                            cashRegisterId:
                                filters.cashRegisterId,

                            closingMode:
                                filters.closingMode
                        },

                        pagination: {
                            page:
                                filters.page,

                            limit:
                                filters.limit,

                            total,

                            totalPages:
                                Math.ceil(
                                    total /
                                    filters.limit
                                ),

                            hasMore:
                                filters.skip +
                                    closings.length <
                                    total
                        },

                        closings
                    };
                },

                TRANSACTION_OPTIONS
            );

        return res.json(result);

    } catch (error) {
        return handleError(res, error);
    }
}

// =====================================
// CONTROLLER — DETALHES INDIVIDUAIS
// =====================================

// Preservar o contrato utilizado pelo
// histórico e pelo comprovante térmico.
//
// Os detalhes coletivos continuam usando
// a rota de recuperação do grupo.

async function getClosingDetails(req, res) {
    res.set(
        "Cache-Control",
        "no-store"
    );

    try {
        const { closingId } =
            req.params;

        if (!validId(closingId)) {
            fail(
                "Identificador do fechamento inválido."
            );
        }

        const result =
            await mongoose.connection.transaction(
                async session => {

                    const store =
                        await verifyAccess(
                            req,
                            session
                        );

                    const record =
                        await CashClosing.findOne({
                            _id: closingId,

                            store: store._id,

                            environment: "test"
                        })
                            .session(session)
                            .lean();

                    if (!record) {
                        fail(
                            "Fechamento não localizado.",
                            404
                        );
                    }

                    const related =
                        await loadRelated(
                            [record],
                            store._id,
                            session
                        );

                    const summary =
                        serializeIndividual(
                            record,
                            related
                        );

                    const cashSession =
                        related.sessions.get(
                            String(record.cashSession)
                        );

                    return {
                        environment: "test",

                        store: {
                            _id:
                                String(store._id),

                            name:
                                store.name,

                            code:
                                store.code || null
                        },

                        cashRegister:
                            summary.cashRegister,

                        cashSession: {
                            _id:
                                String(
                                    cashSession._id
                                ),

                            status:
                                cashSession.status,

                            openedAt:
                                cashSession.openedAt,

                            openedBy:
                                cashSession.openedBy

                                    ? String(
                                        cashSession.openedBy
                                    )

                                    : null,

                            closedAt:
                                cashSession.closedAt
                        },

                        closing: {
                            closingId:
                                String(record._id),

                            storeId:
                                String(record.store),

                            cashRegisterId:
                                String(record.cashRegister),

                            cashSessionId:
                                String(record.cashSession),

                            requestId:
                                record.requestId,

                            environment:
                                record.environment,

                            closingMode:
                                record.closingMode,

                            closedAt:
                                record.closedAt,

                            closedBy:
                                summary.closedBy,

                            status:
                                "closed",

                            cash:
                                record.cash,

                            electronic:
                                record.electronic,

                            differenceReason:
                                record.differenceReason || "",

                            closingNotes:
                                record.closingNotes || "",

                            financialSnapshot:
                                record.financialSnapshot
                        },

                        hasDifferences:
                            summary.hasDifferences
                    };
                },

                TRANSACTION_OPTIONS
            );

        return res.json(result);

    } catch (error) {
        return handleError(res, error);
    }
}

// =====================================
// EXPORTAR CONTROLLERS
// =====================================

module.exports = {
    getClosingHistory,
    getClosingDetails,
    getDateInterval
};

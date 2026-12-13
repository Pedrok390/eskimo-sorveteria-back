
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {

    normalizeOnlineHours,

    getLocalTime,

    evaluateOnlineHours

} = require("../services/stores/onlineHours");

function fixture() {

    return {

        weekly: Array.from(

            { length: 7 },

            (_, index) => ({

                weekday: index + 1,

                closed: false,

                opensAt: "10:00",

                closesAt: "18:00"
            })
        ),

        exceptions: [],

        manualClosedUntil: null
    };
}

function evaluate(settings, timestamp) {

    return evaluateOnlineHours({

        active: true,

        onlineHours: settings

    }, new Date(timestamp));
}

test("Configuracao semanal valida aceita", () => {

    assert.deepEqual(
        normalizeOnlineHours(fixture()),
        fixture()
    );
});

test("Semana incompleta rejeitada", () => {

    const input = fixture();

    input.weekly.pop();

    assert.throws(

        () => normalizeOnlineHours(input),

        { code: "ONLINE_HOURS_WEEK_INVALID" }
    );
});

test("Dia da semana duplicado rejeitado", () => {

    const input = fixture();

    input.weekly[1].weekday = 1;

    assert.throws(

        () => normalizeOnlineHours(input),

        { code: "ONLINE_HOURS_WEEK_INVALID" }
    );
});

test("Horario invalido rejeitado", () => {

    const input = fixture();

    input.weekly[0].opensAt = "25:00";

    assert.throws(

        () => normalizeOnlineHours(input),

        { code: "ONLINE_HOURS_TIME_INVALID" }
    );
});

test("Horario invertido rejeitado", () => {

    const input = fixture();

    input.weekly[0].opensAt = "19:00";

    assert.throws(

        () => normalizeOnlineHours(input),

        { code: "ONLINE_HOURS_INTERVAL_INVALID" }
    );
});

test("Dia fechado nao aceita intervalo ativo", () => {

    const input = fixture();

    input.weekly[0].closed = true;

    assert.throws(

        () => normalizeOnlineHours(input),

        { code: "ONLINE_HOURS_CLOSED_DAY_INVALID" }
    );
});

test("Fuso horario de Sao Paulo utilizado", () => {

    assert.deepEqual(

        getLocalTime(
            new Date("2026-12-14T02:30:00Z")
        ),

        {

            date: "2026-12-13",

            weekday: 7,

            minutes: 1410
        }
    );
});

test("Loja aberta exatamente no horario inicial", () => {

    assert.equal(

        evaluate(
            fixture(),
            "2026-12-14T13:00:00Z"
        ).open,

        true
    );
});

test("Loja fechada antes do horario inicial", () => {

    assert.equal(

        evaluate(
            fixture(),
            "2026-12-14T12:59:59Z"
        ).open,

        false
    );
});

test("Loja fechada exatamente no horario final", () => {

    assert.equal(

        evaluate(
            fixture(),
            "2026-12-14T21:00:00Z"
        ).open,

        false
    );
});

test("Cada dia possui horario independente", () => {

    const input = fixture();

    input.weekly[6] = {

        weekday: 7,

        closed: false,

        opensAt: "09:00",

        closesAt: "18:00"
    };

    assert.equal(

        evaluate(
            input,
            "2026-12-13T12:30:00Z"
        ).open,

        true
    );

    assert.equal(

        evaluate(
            input,
            "2026-12-14T12:30:00Z"
        ).open,

        false
    );
});

test("Dia fechado na semana respeitado", () => {

    const input = fixture();

    input.weekly[1] = {

        weekday: 2,

        closed: true,

        opensAt: null,

        closesAt: null
    };

    const result = evaluate(

        input,

        "2026-12-15T15:00:00Z"
    );

    assert.equal(result.open, false);

    assert.equal(result.reason, "closed_day");
});

test("Feriado fechado prevalece sobre semana", () => {

    const input = fixture();

    input.exceptions.push({

        date: "2026-12-25",

        closed: true,

        opensAt: null,

        closesAt: null
    });

    const result = evaluate(

        input,

        "2026-12-25T15:00:00Z"
    );

    assert.equal(result.open, false);

    assert.equal(result.source, "exception");
});

test("Horario especial permite abrir dia normalmente fechado", () => {

    const input = fixture();

    input.weekly[4] = {

        weekday: 5,

        closed: true,

        opensAt: null,

        closesAt: null
    };

    input.exceptions.push({

        date: "2026-12-25",

        closed: false,

        opensAt: "12:00",

        closesAt: "15:00"
    });

    assert.equal(

        evaluate(
            input,
            "2026-12-25T16:00:00Z"
        ).open,

        true
    );
});

test("Data especial inexistente rejeitada", () => {

    const input = fixture();

    input.exceptions.push({

        date: "2026-02-30",

        closed: true,

        opensAt: null,

        closesAt: null
    });

    assert.throws(

        () => normalizeOnlineHours(input),

        { code: "ONLINE_HOURS_DATE_INVALID" }
    );
});

test("Datas especiais duplicadas rejeitadas", () => {

    const input = fixture();

    const exception = {

        date: "2026-12-25",

        closed: true,

        opensAt: null,

        closesAt: null
    };

    input.exceptions = [
        exception,
        { ...exception }
    ];

    assert.throws(

        () => normalizeOnlineHours(input),

        { code: "ONLINE_HOURS_DUPLICATE_DATE" }
    );
});

test("Fechamento manual possui prioridade", () => {

    const input = fixture();

    input.manualClosedUntil =
        "2026-12-14T17:00:00.000Z";

    const result = evaluate(

        input,

        "2026-12-14T15:00:00Z"
    );

    assert.equal(result.open, false);

    assert.equal(result.reason, "manual_closed");
});

test("Fechamento manual expira automaticamente", () => {

    const input = fixture();

    input.manualClosedUntil =
        "2026-12-14T17:00:00.000Z";

    assert.equal(

        evaluate(
            input,
            "2026-12-14T17:00:00Z"
        ).open,

        true
    );
});

test("Fechamento ate meia-noite aceito", () => {

    const input = fixture();

    input.weekly[0].closesAt = "24:00";

    assert.equal(

        evaluate(
            input,
            "2026-12-15T02:59:00Z"
        ).open,

        true
    );
});

test("Loja antiga sem configuracao permanece compativel", () => {

    const result = evaluateOnlineHours({

        active: true

    }, new Date("2026-12-14T03:00:00Z"));

    assert.equal(result.open, true);

    assert.equal(result.configured, false);

    assert.equal(result.reason, "not_configured");
});

test("Loja inativa permanece fechada", () => {

    const result = evaluateOnlineHours({

        active: false,

        onlineHours: fixture()

    }, new Date("2026-12-14T15:00:00Z"));

    assert.equal(result.open, false);

    assert.equal(result.reason, "store_inactive");
});

test("Configuracao persistida invalida nao autoriza pedidos", () => {

    const result = evaluate(

        { weekly: [] },

        "2026-12-14T15:00:00Z"
    );

    assert.equal(result.open, false);

    assert.equal(

        result.reason,

        "invalid_configuration"
    );
});

test("Campos administrativos desconhecidos rejeitados", () => {

    assert.throws(

        () => normalizeOnlineHours({

            ...fixture(),

            active: true
        }),

        { code: "ONLINE_HOURS_INVALID" }
    );
});

test("Modelo preserva configuracoes anteriores da unidade", async () => {

    const Store = require("../models/stores");

    const store = new Store({

        name: "Unidade teste",

        code: "TESTE-HORARIO"
    });

    await store.validate();

    assert.equal(store.onlineHours, null);

    assert.equal(store.onlineHoursRevision, 0);

    assert.equal(

        store.cashSettings.operationMode,

        "shared"
    );

    assert.equal(

        store.onlineOrderSettings.paymentMethods.pix.enabled,

        true
    );
});

test("Modelo rejeita horario inconsistente", async () => {

    const Store = require("../models/stores");

    const store = new Store({

        name: "Unidade teste",

        code: "TESTE-HORARIO",

        onlineHours: {
            weekly: []
        }
    });

    await assert.rejects(

        () => store.validate(),

        error =>
            Boolean(error.errors?.onlineHours)
    );
});

// =====================================
// TESTE INTEGRADO COM MONGODB
// =====================================

test(

    "Configuracao online persistida por unidade",

    {

        skip:
            process.env.ONLINE_HOURS_DB_TEST !== "true",

        timeout: 30000
    },

    async t => {

        require("dotenv").config({
            quiet: true
        });

        const crypto = require("node:crypto");

        const mongoose = require("mongoose");

        const {

            isFiscalApprovalConfiguration,

            isApprovalEnvironment

        } = require("../config/environment");

        const {

            createOnlineHoursController

        } = require("../controllers/onlineHours");

        const Store = require("../models/stores");

        assert.equal(
            isFiscalApprovalConfiguration(),
            true
        );

        mongoose.set("autoCreate", false);
        mongoose.set("autoIndex", false);

        await mongoose.connect(

            process.env.MONGODB_URI,

            {

                autoCreate: false,

                autoIndex: false,

                serverSelectionTimeoutMS: 5000
            }
        );

        const connection =
            mongoose.connection;

        const runId =
            crypto.randomBytes(12).toString("hex");

        const collection =
            "online_hours_store_test_" + runId;

        let cleanupAllowed = false;

        function guard() {

            assert.equal(

                isApprovalEnvironment(

                    connection,

                    "PDV_TEST_ENABLED"
                ),

                true
            );
        }

        try {

            guard();

            const found = await connection.db
                .listCollections({ name: collection })
                .toArray();

            assert.equal(found.length, 0);

            cleanupAllowed = true;

            const storeModel = connection.model(

                "OnlineHoursStoreTest_" + runId,

                Store.schema.clone(),

                collection
            );

            const owner = {

                _id: new mongoose.Types.ObjectId(),

                active: true,

                role: "owner"
            };

            const otherOwner = {

                ...owner,

                _id: new mongoose.Types.ObjectId()
            };

            const store = await storeModel.create({

                name: "Unidade A",

                code: "TESTE-A",

                owners: [owner._id]
            });

            const otherStore = await storeModel.create({

                name: "Unidade B",

                code: "TESTE-B",

                owners: [otherOwner._id]
            });

            const controller =
                createOnlineHoursController({
                    storeModel
                });

            async function call(

                method,

                user,

                storeId,

                body
            ) {

                guard();

                const output = {
                    status: 200
                };

                const res = {

                    set() {
                        return this;
                    },

                    status(value) {
                        output.status = value;
                        return this;
                    },

                    json(value) {
                        output.data = value;
                        return this;
                    }
                };

                await controller[method]({

                    currentUser: user,

                    params: {
                        storeId: String(storeId)
                    },

                    body

                }, res, error => {
                    throw error;
                });

                return output;
            }

            await t.test(

                "Proprietario salva configuracao da unidade",

                async () => {

                    const result = await call(

                        "updateOnlineHours",

                        owner,

                        store._id,

                        {

                            revision: 0,

                            settings: fixture()
                        }
                    );

                    assert.equal(result.status, 200);

                    assert.equal(result.data.revision, 1);

                    const saved =
                        await storeModel.findById(
                            store._id
                        ).lean();

                    assert.deepEqual(

                        saved.onlineHours,

                        fixture()
                    );

                    assert.equal(

                        saved.cashSettings.operationMode,

                        "shared"
                    );
                }
            );

            await t.test(

                "Revisao antiga nao sobrescreve horario atual",

                async () => {

                    const result = await call(

                        "updateOnlineHours",

                        owner,

                        store._id,

                        {

                            revision: 0,

                            settings: fixture()
                        }
                    );

                    assert.equal(result.status, 409);
                }
            );

            await t.test(

                "Funcionario nao altera configuracao",

                async () => {

                    const result = await call(

                        "updateOnlineHours",

                        {

                            ...owner,

                            role: "employee"
                        },

                        store._id,

                        {

                            revision: 1,

                            settings: fixture()
                        }
                    );

                    assert.equal(result.status, 403);
                }
            );

            await t.test(

                "Outra unidade nao pode ser alterada",

                async () => {

                    const result = await call(

                        "updateOnlineHours",

                        owner,

                        otherStore._id,

                        {

                            revision: 0,

                            settings: fixture()
                        }
                    );

                    assert.equal(result.status, 403);

                    const untouched =
                        await storeModel.findById(
                            otherStore._id
                        );

                    assert.equal(
                        untouched.onlineHours,
                        null
                    );
                }
            );

            await t.test(

                "Consulta publica nao expoe configuracoes privadas",

                async () => {

                    const result = await call(

                        "getPublicOnlineStatus",

                        null,

                        store._id
                    );

                    assert.equal(result.status, 200);

                    assert.equal(

                        typeof result.data.open,

                        "boolean"
                    );

                    assert.equal(

                        result.data.configured,

                        true
                    );

                    for (const key of [

                        "settings",

                        "revision",

                        "owners",

                        "exceptions",

                        "weekly"

                    ]) {

                        assert.equal(

                            Object.hasOwn(
                                result.data,
                                key
                            ),

                            false
                        );
                    }
                }
            );

            await t.test(

                "Configuracao permanece isolada por unidade",

                async () => {

                    const result = await call(

                        "getOnlineHours",

                        otherOwner,

                        otherStore._id
                    );

                    assert.equal(result.status, 200);

                    assert.equal(result.data.settings, null);

                    assert.equal(result.data.revision, 0);

                    const blocked = await call(

                        "getOnlineHours",

                        otherOwner,

                        store._id
                    );

                    assert.equal(blocked.status, 403);
                }
            );

        } finally {

            try {

                if (cleanupAllowed) {

                    guard();

                    assert.match(

                        collection,

                        /^online_hours_store_test_[a-f0-9]{24}$/
                    );

                    const found = await connection.db
                        .listCollections({
                            name: collection
                        }).toArray();

                    if (found.length === 1) {

                        await connection.db
                            .collection(collection)
                            .drop();
                    }

                    console.log(
                        "[OK] Colecao temporaria removida"
                    );
                }

            } finally {

                await mongoose.disconnect();
            }
        }
    }
);

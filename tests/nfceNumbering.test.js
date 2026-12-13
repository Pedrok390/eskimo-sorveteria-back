"use strict";

const test = require("node:test");

const assert = require("node:assert/strict");

const crypto = require("node:crypto");

const mongoose = require("mongoose");

const FiscalDocumentReservation = require(

    "../models/fiscalDocumentReservations"
);

const {

    normalizeReservation,

    createNumberingService

} = require("../services/fiscal/nfceNumbering");

// =====================================
// DADOS FICTICIOS
// =====================================

const STORE = "111111111111111111111111";

function fixture(changes = {}) {

    return {

        storeId: STORE,

        issuerCnpj: "11222333000181",

        environment: "homologation",

        offlineTest: true,

        series: 1,

        firstNumber: 1,

        operationId: crypto.randomUUID(),

        operationHash: "a".repeat(64),

        ...changes
    };
}

// =====================================
// REPOSITORIO SIMULADO
// =====================================

function repository() {

    const records = [];

    function matches(record, filter) {

        return Object.entries(filter)
            .every(([key, value]) =>

                record[key] === value
            );
    }

    const dependencies = {

        guard() {},

        async ensureIndexes() {},

        async findOperation(filter) {

            return records.find(record =>

                matches(record, filter)

            ) || null;
        },

        async findLatest(filter) {

            return records.filter(record =>

                matches(record, filter)

            ).sort((a, b) =>

                b.number - a.number

            )[0] || null;
        },

        async insertReservation(data) {

            // Simular os dois indices unicos.

            const duplicate =
                records.some(record =>

                    (

                        record.issuerCnpj ===
                            data.issuerCnpj &&

                        record.environment ===
                            data.environment &&

                        record.documentModel ===
                            data.documentModel &&

                        record.series === data.series &&

                        record.number === data.number

                    ) ||

                    (

                        record.store === data.store &&

                        record.environment ===
                            data.environment &&

                        record.documentModel ===
                            data.documentModel &&

                        record.operationId ===
                            data.operationId
                    )
                );

            if (duplicate) {

                throw Object.assign(

                    new Error("duplicate"),

                    { code: 11000 }
                );
            }

            const record = {

                ...data,

                _id: new mongoose.Types.ObjectId()
                    .toString()
            };

            records.push(record);

            return record;
        }
    };

    return {

        records,

        dependencies,

        reserve:
            createNumberingService(
                dependencies
            )
    };
}

test("Primeiro numero explicitamente configurado", async () => {

    const { reserve } = repository();

    const result = await reserve(

        fixture({ firstNumber: 150 })
    );

    assert.equal(result.number, 150);

    assert.equal(result.numberReserved, true);

    assert.equal(result.authorized, false);

    assert.equal(result.emissionEnabled, false);
});

test("Numeracao sequencial", async () => {

    const { reserve } = repository();

    const first = await reserve(fixture());

    const second = await reserve(fixture());

    assert.equal(first.number, 1);

    assert.equal(second.number, 2);
});

test("Repetir operacao recupera mesma reserva", async () => {

    const { reserve, records } = repository();

    const input = fixture();

    const first = await reserve(input);

    const second = await reserve(input);

    assert.deepEqual(first, second);

    assert.equal(records.length, 1);
});

test("Mesma operacao com dados diferentes rejeitada", async () => {

    const { reserve } = repository();

    const input = fixture();

    await reserve(input);

    await assert.rejects(

        reserve({

            ...input,

            operationHash:
                "b".repeat(64)
        }),

        { code: "NFCE_NUMBERING_OPERATION_CONFLICT" }
    );
});

test("Series possuem sequencias independentes", async () => {

    const { reserve } = repository();

    const first = await reserve(

        fixture({ series: 1 })
    );

    const second = await reserve(

        fixture({ series: 2 })
    );

    assert.equal(first.number, 1);

    assert.equal(second.number, 1);
});

test("CNPJs diferentes possuem sequencias independentes", async () => {

    const { reserve } = repository();

    const first = await reserve(fixture());

    const second = await reserve(

        fixture({

            storeId:
                "222222222222222222222222",

            issuerCnpj:
                "11444777000161"
        })
    );

    assert.equal(first.number, 1);

    assert.equal(second.number, 1);
});

test("Mesmo CNPJ compartilha sequencia entre unidades", async () => {

    const { reserve } = repository();

    const first = await reserve(fixture());

    const second = await reserve(

        fixture({

            storeId:
                "222222222222222222222222"
        })
    );

    assert.equal(first.number, 1);

    assert.equal(second.number, 2);
});

test("Vinte reservas simultaneas sem duplicidade", async () => {

    const { reserve, records } = repository();

    const results = await Promise.all(

        Array.from(

            { length: 20 },

            () => reserve(fixture())
        )
    );

    assert.equal(records.length, 20);

    assert.equal(

        new Set(

            results.map(item => item.number)

        ).size,

        20
    );

    assert.deepEqual(

        results.map(item => item.number)
            .sort((a, b) => a - b),

        Array.from(

            { length: 20 },

            (_, index) => index + 1
        )
    );
});

test("Operacao simultanea repetida gera somente uma reserva", async () => {

    const { reserve, records } = repository();

    const input = fixture();

    const results = await Promise.all(

        Array.from(

            { length: 10 },

            () => reserve(input)
        )
    );

    assert.equal(records.length, 1);

    assert.equal(

        new Set(

            results.map(item => item.reservationId)

        ).size,

        1
    );
});

test("Limite maximo nao reinicia automaticamente", async () => {

    const { reserve } = repository();

    const last = await reserve(

        fixture({

            firstNumber: 999999999
        })
    );

    assert.equal(last.number, 999999999);

    await assert.rejects(

        reserve(fixture()),

        { code: "NFCE_NUMBERING_EXHAUSTED" }
    );
});

test("Nao permite saltar sequencia existente", async () => {

    const { reserve } = repository();

    await reserve(fixture());

    await assert.rejects(

        reserve(

            fixture({

                firstNumber: 100
            })
        ),

        { code: "NFCE_NUMBERING_SEQUENCE_CONFLICT" }
    );
});

test("Producao bloqueada", () => {

    assert.throws(

        () => normalizeReservation(

            fixture({

                environment: "production"
            })
        ),

        { code: "NFCE_NUMBERING_OFFLINE_REQUIRED" }
    );
});

test("Modo experimental obrigatorio", () => {

    assert.throws(

        () => normalizeReservation(

            fixture({ offlineTest: false })
        ),

        { code: "NFCE_NUMBERING_OFFLINE_REQUIRED" }
    );
});

test("Serie invalida rejeitada", () => {

    assert.throws(

        () => normalizeReservation(

            fixture({ series: -1 })
        ),

        { code: "NFCE_NUMBERING_SERIES_INVALID" }
    );
});

test("Numero inicial obrigatorio", () => {

    assert.throws(

        () => normalizeReservation(

            fixture({ firstNumber: undefined })
        ),

        { code: "NFCE_NUMBERING_INITIAL_INVALID" }
    );
});

test("CNPJ invalido rejeitado", () => {

    assert.throws(

        () => normalizeReservation(

            fixture({

                issuerCnpj: "00000000000000"
            })
        ),

        { code: "NFCE_NUMBERING_ISSUER_INVALID" }
    );
});

test("Hash da operacao invalido rejeitado", () => {

    assert.throws(

        () => normalizeReservation(

            fixture({

                operationHash: "invalid"
            })
        ),

        { code: "NFCE_NUMBERING_OPERATION_INVALID" }
    );
});

test("Ambiente proibido impede acesso ao repositorio", async () => {

    const { dependencies } = repository();

    let calls = 0;

    const reserve = createNumberingService({

        ...dependencies,

        guard() {

            throw Object.assign(

                new Error("blocked"),

                { code: "ENVIRONMENT_BLOCKED" }
            );
        },

        async ensureIndexes() {

            calls++;
        }
    });

    await assert.rejects(

        reserve(fixture()),

        { code: "ENVIRONMENT_BLOCKED" }
    );

    assert.equal(calls, 0);
});

test("Falha de persistencia nao retorna reserva falsa", async () => {

    const { dependencies } = repository();

    const reserve = createNumberingService({

        ...dependencies,

        async insertReservation() {

            throw Object.assign(

                new Error("write failed"),

                { code: "WRITE_FAILED" }
            );
        }
    });

    await assert.rejects(

        reserve(fixture()),

        { code: "WRITE_FAILED" }
    );
});

test("Modelo possui dois indices unicos", () => {

    const indexes =
        FiscalDocumentReservation.schema.indexes();

    const unique = indexes.filter(

        ([, options]) => options.unique === true
    );

    assert.equal(unique.length, 2);
});

test("Modelo aceita reserva sem autorizacao", async () => {

    const {

        firstNumber,

        ...data

    } = normalizeReservation(fixture());

    const record =
        new FiscalDocumentReservation({

            ...data,

            number: firstNumber
        });

    await record.validate();

    assert.equal(record.status, "reserved");

    assert.equal(record.emissionEnabled, false);
});

test("Modelo nao permite registrar autorizacao ficticia", async () => {

    const {

        firstNumber,

        ...data

    } = normalizeReservation(fixture());

    const record =
        new FiscalDocumentReservation({

            ...data,

            number: firstNumber,

            status: "authorized"
        });

    await assert.rejects(record.validate());
});

test("Modelo nao permite habilitar emissao", async () => {

    const {

        firstNumber,

        ...data

    } = normalizeReservation(fixture());

    const record =
        new FiscalDocumentReservation({

            ...data,

            number: firstNumber,

            emissionEnabled: true
        });

    await assert.rejects(record.validate());
});

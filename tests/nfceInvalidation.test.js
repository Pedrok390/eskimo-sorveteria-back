
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {

    calculateDeadline,

    prepareExperimentalInvalidation,

    interpretExperimentalInvalidation

} = require("../services/fiscal/nfceInvalidation");

const STORE = "111111111111111111111111";

function fixture() {

    return {

        storeId: STORE,

        actor: {

            userId: "222222222222222222222222",

            storeId: STORE,

            role: "owner"
        },

        issuerCnpj: "11222333000181",

        environment: "homologation",

        experimentalInvalidationTest: true,

        simulation: true,

        series: 1,

        firstNumber: 101,

        lastNumber: 103,

        gapDate: "2026-12-13",

        requestedDate: "2026-12-13",

        justification:

            "Quebra de numeracao fiscal simulada",

        evidence: {

            source: "test_fixture",

            complete: true,

            storeId: STORE,

            issuerCnpj: "11222333000181",

            series: 1,

            documentModel: 65,

            gapDate: "2026-12-13",

            lowerUsedNumber: 100,

            upperUsedNumber: 104,

            numbers: [101, 102, 103].map(number => ({

                number,

                status: "unused",

                reserved: false,

                signed: false,

                transmissionAttempt: false,

                contingencyPending: false,

                previousInvalidation: false
            }))
        }
    };
}

function responseFixture() {

    return [

        '<retInutNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">',

        "<infInut>",

        "<tpAmb>2</tpAmb>",

        "<verAplic>SIMULACAO</verAplic>",

        "<cStat>102</cStat>",

        "<xMotivo>INUTILIZACAO SIMULADA</xMotivo>",

        "<cUF>33</cUF>",

        "<ano>26</ano>",

        "<CNPJ>11222333000181</CNPJ>",

        "<mod>65</mod>",

        "<serie>1</serie>",

        "<nNFIni>101</nNFIni>",

        "<nNFFin>103</nNFFin>",

        "<dhRecbto>2026-12-13T11:00:00-03:00</dhRecbto>",

        "<nProt>133260000000001</nProt>",

        "</infInut></retInutNFe>"

    ].join("");
}

function interpret(responseXml, request) {

    return interpretExperimentalInvalidation({

        request:

            request ||

            prepareExperimentalInvalidation(fixture()),

        responseXml,

        experimentalInvalidationTest: true
    });
}

test("Faixa inutilizada experimental possui identificador valido", () => {

    const result =
        prepareExperimentalInvalidation(fixture());

    assert.equal(result.requestId.length, 43);

    assert.equal(result.documentModel, 65);

    assert.match(result.xml, /<nNFIni>101<\/nNFIni>/);

    assert.match(result.xml, /<nNFFin>103<\/nNFFin>/);

    assert.equal(result.invalidated, false);

    assert.equal(result.transmitted, false);
});

test("Solicitacao possui hash deterministico", () => {

    assert.deepEqual(

        prepareExperimentalInvalidation(fixture()),

        prepareExperimentalInvalidation(fixture())
    );
});

test("Prazo atravessa corretamente o ano", () => {

    assert.equal(

        calculateDeadline("2026-12-13"),

        "2027-01-10"
    );
});

test("Prazo vencido gera alerta sem alterar numeracao", () => {

    const input = fixture();

    input.requestedDate = "2027-01-11";

    const result =
        prepareExperimentalInvalidation(input);

    assert.equal(result.overdue, true);

    assert.equal(result.invalidated, false);
});

test("Data inexistente rejeitada", () => {

    assert.throws(

        () => calculateDeadline("2026-02-30"),

        { code: "NFCE_INVALIDATION_DATE_INVALID" }
    );
});

test("Producao permanece bloqueada", () => {

    const input = fixture();

    input.environment = "production";

    assert.throws(

        () => prepareExperimentalInvalidation(input),

        { code: "NFCE_INVALIDATION_TEST_REQUIRED" }
    );
});

test("Funcionario nao inutiliza numeracao", () => {

    const input = fixture();

    input.actor.role = "employee";

    assert.throws(

        () => prepareExperimentalInvalidation(input),

        { code: "NFCE_INVALIDATION_PERMISSION_DENIED" }
    );
});

test("Proprietario de outra unidade bloqueado", () => {

    const input = fixture();

    input.actor.storeId = "999999999999999999999999";

    assert.throws(

        () => prepareExperimentalInvalidation(input),

        { code: "NFCE_INVALIDATION_PERMISSION_DENIED" }
    );
});

test("CNPJ invalido rejeitado", () => {

    const input = fixture();

    input.issuerCnpj = "00000000000000";

    assert.throws(

        () => prepareExperimentalInvalidation(input),

        { code: "NFCE_INVALIDATION_ISSUER_INVALID" }
    );
});

test("Faixa invertida rejeitada", () => {

    const input = fixture();

    input.lastNumber = 100;

    assert.throws(

        () => prepareExperimentalInvalidation(input),

        { code: "NFCE_INVALIDATION_RANGE_INVALID" }
    );
});

test("Faixa excessiva rejeitada", () => {

    const input = fixture();

    input.lastNumber = 1101;

    assert.throws(

        () => prepareExperimentalInvalidation(input),

        { code: "NFCE_INVALIDATION_RANGE_INVALID" }
    );
});

test("Evidencia incompleta rejeitada", () => {

    const input = fixture();

    input.evidence.numbers.pop();

    assert.throws(

        () => prepareExperimentalInvalidation(input),

        { code: "NFCE_INVALIDATION_EVIDENCE_INVALID" }
    );
});

test("Numero duplicado na evidencia rejeitado", () => {

    const input = fixture();

    input.evidence.numbers[1].number = 101;

    assert.throws(

        () => prepareExperimentalInvalidation(input),

        { code: "NFCE_INVALIDATION_EVIDENCE_INVALID" }
    );
});

for (const status of [

    "authorized",

    "cancelled",

    "denied",

    "unknown",

    "invalidated"

]) {

    test("Numero protegido: " + status, () => {

        const input = fixture();

        input.evidence.numbers[0].status = status;

        assert.throws(

            () => prepareExperimentalInvalidation(input),

            { code: "NFCE_INVALIDATION_NUMBER_PROTECTED" }
        );
    });
}

for (const field of [

    "reserved",

    "signed",

    "transmissionAttempt",

    "contingencyPending",

    "previousInvalidation"

]) {

    test("Evidencia protegida: " + field, () => {

        const input = fixture();

        input.evidence.numbers[0][field] = true;

        assert.throws(

            () => prepareExperimentalInvalidation(input),

            { code: "NFCE_INVALIDATION_NUMBER_PROTECTED" }
        );
    });
}

test("Justificativa curta rejeitada", () => {

    const input = fixture();

    input.justification = "Falha";

    assert.throws(

        () => prepareExperimentalInvalidation(input),

        { code: "NFCE_INVALIDATION_JUSTIFICATION_INVALID" }
    );
});

test("Justificativa escapa caracteres XML", () => {

    const input = fixture();

    input.justification =

        "Falha simulada entre A & B <teste>";

    const result =
        prepareExperimentalInvalidation(input);

    assert.match(result.xml, /&amp;/);

    assert.match(result.xml, /&lt;teste&gt;/);
});

test("Codigo 102 completo confirma apenas simulacao", () => {

    const result = interpret(responseFixture());

    assert.equal(result.status, "simulated_invalidated");

    assert.equal(result.simulatedInvalidation, true);

    assert.equal(result.invalidated, false);

    assert.equal(result.providerVerified, false);

    assert.equal(result.transmitted, false);

    assert.equal(result.emissionEnabled, false);
});

test("Codigo 102 sem protocolo permanece desconhecido", () => {

    const result = interpret(

        responseFixture().replace(

            /<nProt>.*?<\/nProt>/,

            ""
        )
    );

    assert.equal(result.status, "unknown");
});

test("Faixa divergente nao confirma inutilizacao", () => {

    const result = interpret(

        responseFixture().replace(

            "<nNFFin>103</nNFFin>",

            "<nNFFin>104</nNFFin>"
        )
    );

    assert.equal(result.status, "unknown");
});

test("Retorno de producao bloqueado", () => {

    const result = interpret(

        responseFixture().replace(

            "<tpAmb>2</tpAmb>",

            "<tpAmb>1</tpAmb>"
        )
    );

    assert.equal(result.status, "unknown");
});

test("Retorno sem sucesso exige revisao", () => {

    const result = interpret(

        responseFixture().replace(

            "<cStat>102</cStat>",

            "<cStat>206</cStat>"
        )
    );

    assert.equal(result.status, "review_required");

    assert.equal(result.automaticRetry, false);
});

test("Timeout nao permite inutilizacao automatica", () => {

    const result = interpret("");

    assert.equal(result.status, "unknown");

    assert.equal(result.invalidated, false);

    assert.equal(result.automaticRetry, false);
});

test("Solicitacao adulterada bloqueia interpretacao", () => {

    const request =
        prepareExperimentalInvalidation(fixture());

    request.lastNumber = 104;

    assert.throws(

        () => interpret(responseFixture(), request),

        { code: "NFCE_INVALIDATION_REQUEST_INTEGRITY" }
    );
});


const crypto = require("node:crypto");

const {
    fiscalInvalidationAttemptSchema
} = require("../models/fiscalInvalidationAttempts");

const {
    createExperimentalInvalidationLedger
} = require("../services/fiscal/nfceInvalidationLedger");

test("Auditoria fiscal protege dados privados", () => {

    for (const field of [

        "requestSnapshot",

        "evidence",

        "responseXml"

    ]) {

        const options =
            fiscalInvalidationAttemptSchema.path(field)
                .options;

        assert.equal(options.select, false);

        assert.equal(options.immutable, true);
    }
});

test(

    "Inutilizacao persistida no MongoDB isolado",

    {

        skip:

            process.env.NFCE_INVALIDATION_DB_TEST !== "true",

        timeout: 120000
    },

    async t => {

        require("dotenv").config({

            quiet: true
        });

        const mongoose = require("mongoose");

        const {

            isFiscalApprovalConfiguration,

            isApprovalEnvironment

        } = require("../config/environment");

        mongoose.set("autoCreate", false);

        mongoose.set("autoIndex", false);

        assert.equal(

            isFiscalApprovalConfiguration(),

            true
        );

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

        const collections = [

            "nfce_invalidation_reservation_test_" + runId,

            "nfce_invalidation_attempt_test_" + runId
        ];

        let cleanupAllowed = false;

        function guard() {

            assert.equal(

                isApprovalEnvironment(

                    connection,

                    "FISCAL_CERTIFICATE_TEST_ENABLED"
                ),

                true
            );
        }

        try {

            guard();

            for (const name of collections) {

                const found =
                    await connection.db.listCollections({

                        name

                    }).toArray();

                assert.equal(found.length, 0);
            }

            cleanupAllowed = true;

            const ledger =
                createExperimentalInvalidationLedger({

                    connection,

                    runId
                });

            await ledger.ensureIndexes();

            const input = fixture();

            const responseXml =
                responseFixture();

            const sequence = {

                store: STORE,

                issuerCnpj: input.issuerCnpj,

                environment: "homologation",

                documentModel: 65,

                series: 1
            };

            function reservationData(number, status = "reserved") {

                return {

                    ...sequence,

                    number,

                    operationId: crypto.randomUUID(),

                    operationHash:

                        crypto.randomBytes(32)
                            .toString("hex"),

                    status,

                    emissionEnabled: false
                };
            }

            async function seed(number) {

                guard();

                return ledger.reservationModel.create(

                    reservationData(number)
                );
            }

            // =====================================
            // TESTE DA CORRECAO DO SCHEMA
            // =====================================

            await t.test(

                "Schema experimental aceita hold sem alterar modelo original",

                async () => {

                    const OriginalReservation =
                        require("../models/fiscalDocumentReservations");

                    const data =
                        reservationData(

                            101,

                            "invalidation_hold"
                        );

                    await new ledger.reservationModel(

                        data

                    ).validate();

                    await new ledger.reservationModel({

                        ...data,

                        status: "reserved"

                    }).validate();

                    await assert.rejects(

                        () => new OriginalReservation(

                            data

                        ).validate(),

                        error =>

                            error.errors?.status?.kind === "enum"
                    );

                    await assert.rejects(

                        () => new ledger.reservationModel({

                            ...data,

                            status: "invalidated"

                        }).validate(),

                        error =>

                            error.errors?.status?.kind === "enum"
                    );

                    assert.equal(

                        await ledger.reservationModel.countDocuments(),

                        0
                    );
                }
            );

            await seed(100);

            await seed(104);

            const operation = {

                input,

                responseXml
            };

            let original;

            // =====================================
            // CONCORRENCIA
            // =====================================

            await t.test(

                "Cinco solicitacoes simultaneas geram um registro",

                async () => {

                    const settled = await Promise.allSettled(

                        Array.from(

                            { length: 5 },

                            () => ledger.recordSimulation(operation)
                        )
                    );

                    for (const result of settled) {

                        if (result.status === "rejected") {

                            throw result.reason;
                        }
                    }

                    const results =
                        settled.map(result => result.value);

                    original = results[0];

                    for (const result of results) {

                        assert.equal(

                            result.invalidationId,

                            original.invalidationId
                        );

                        assert.equal(

                            result.simulatedInvalidation,

                            true
                        );

                        assert.equal(result.invalidated, false);
                    }

                    assert.equal(

                        await ledger.attemptModel.countDocuments(),

                        1
                    );
                }
            );

            assert.ok(

                original,

                "Registro inicial nao foi persistido"
            );

            await t.test(

                "Tres numeros protegidos no mesmo indice fiscal",

                async () => {

                    const holds =
                        await ledger.reservationModel.find({

                            status: "invalidation_hold"

                        }).sort({ number: 1 }).lean();

                    assert.deepEqual(

                        holds.map(item => item.number),

                        [101, 102, 103]
                    );

                    for (const hold of holds) {

                        assert.equal(

                            hold.operationHash,

                            original.requestHash
                        );
                    }
                }
            );

            await t.test(

                "Faixa sobreposta nao cria novo registro",

                async () => {

                    const overlapping = fixture();

                    overlapping.firstNumber = 102;

                    overlapping.evidence.numbers =
                        overlapping.evidence.numbers.slice(1);

                    await assert.rejects(

                        () => ledger.recordSimulation({

                            input: overlapping,

                            responseXml: ""
                        }),

                        { code: "NFCE_INVALIDATION_NUMBER_PROTECTED" }
                    );
                }
            );

            await t.test(

                "Nova resposta nao substitui protocolo original",

                async () => {

                    await assert.rejects(

                        () => ledger.recordSimulation({

                            input,

                            responseXml: ""
                        }),

                        { code: "NFCE_INVALIDATION_LEDGER_CONFLICT" }
                    );
                }
            );

            await t.test(

                "Numeracao normal continua na sequencia correta",

                async () => {

                    const next = await ledger.reserve({

                        storeId: STORE,

                        issuerCnpj: input.issuerCnpj,

                        environment: "homologation",

                        offlineTest: true,

                        series: 1,

                        firstNumber: 1,

                        operationId: crypto.randomUUID(),

                        operationHash: "a".repeat(64)
                    });

                    assert.equal(next.number, 105);

                    assert.equal(next.numberReserved, true);
                }
            );

            function gapFixture(offset) {

                const result = fixture();

                result.firstNumber += offset;

                result.lastNumber += offset;

                result.evidence.lowerUsedNumber += offset;

                result.evidence.upperUsedNumber += offset;

                result.evidence.numbers =

                    result.evidence.numbers.map(item => ({

                        ...item,

                        number: item.number + offset
                    }));

                return result;
            }

            await t.test(

                "Numero reservado impede inutilizacao de toda a faixa",

                async () => {

                    await seed(200);

                    await seed(202);

                    await seed(204);

                    await assert.rejects(

                        () => ledger.recordSimulation({

                            input: gapFixture(100),

                            responseXml: ""
                        }),

                        { code: "NFCE_INVALIDATION_NUMBER_PROTECTED" }
                    );

                    assert.equal(

                        await ledger.reservationModel.countDocuments({

                            number: {

                                $gte: 201,

                                $lte: 203
                            },

                            status: "invalidation_hold"
                        }),

                        0
                    );

                    assert.equal(

                        await ledger.attemptModel.countDocuments(),

                        1
                    );
                }
            );

            await t.test(

                "Timeout preserva bloqueio preventivo",

                async () => {

                    await seed(300);

                    await seed(304);

                    const result =
                        await ledger.recordSimulation({

                            input: gapFixture(200),

                            responseXml: ""
                        });

                    assert.equal(result.status, "unknown");

                    assert.equal(result.invalidated, false);

                    assert.equal(result.automaticRetry, false);

                    assert.equal(

                        await ledger.reservationModel.countDocuments({

                            number: {

                                $gte: 301,

                                $lte: 303
                            },

                            status: "invalidation_hold"
                        }),

                        3
                    );
                }
            );

            await t.test(

                "Auditoria nao expoe XML ou evidencia privada",

                async () => {

                    const result =
                        await ledger.getSummary({

                            storeId: STORE,

                            actor: input.actor,

                            requestId: original.requestId
                        });

                    assert.equal(

                        result.protocol,

                        original.protocol
                    );

                    for (const field of [

                        "requestSnapshot",

                        "responseXml",

                        "evidence"

                    ]) {

                        assert.equal(

                            Object.hasOwn(result, field),

                            false
                        );
                    }
                }
            );

            await t.test(

                "Funcionario nao consulta auditoria fiscal",

                async () => {

                    await assert.rejects(

                        () => ledger.getSummary({

                            storeId: STORE,

                            requestId: original.requestId,

                            actor: {

                                ...input.actor,

                                role: "employee"
                            }
                        }),

                        { code: "NFCE_INVALIDATION_PERMISSION_DENIED" }
                    );
                }
            );

            await t.test(

                "Outra unidade nao recupera auditoria",

                async () => {

                    const otherStore =
                        new mongoose.Types.ObjectId()
                            .toString();

                    const result =
                        await ledger.getSummary({

                            storeId: otherStore,

                            requestId: original.requestId,

                            actor: {

                                ...input.actor,

                                storeId: otherStore
                            }
                        });

                    assert.equal(result, null);
                }
            );

            await t.test(

                "Mesmo CNPJ protege numeracao entre unidades",

                async () => {

                    const other = fixture();

                    other.storeId =
                        new mongoose.Types.ObjectId()
                            .toString();

                    other.actor.storeId =
                        other.storeId;

                    other.evidence.storeId =
                        other.storeId;

                    await assert.rejects(

                        () => ledger.recordSimulation({

                            input: other,

                            responseXml
                        }),

                        { code: "NFCE_INVALIDATION_LEDGER_CONFLICT" }
                    );
                }
            );

            await t.test(

                "Falha durante gravacao reverte toda a transacao",

                async () => {

                    await seed(400);

                    await seed(404);

                    const originalInsert =
                        ledger.reservationModel.insertMany;

                    try {

                        ledger.reservationModel.insertMany =
                            async function () {

                                throw Object.assign(

                                    new Error("Falha simulada"),

                                    {

                                        code: "NFCE_TEST_INTERRUPTED"
                                    }
                                );
                            };

                        await assert.rejects(

                            () => ledger.recordSimulation({

                                input: gapFixture(300),

                                responseXml: ""
                            }),

                            { code: "NFCE_TEST_INTERRUPTED" }
                        );

                    } finally {

                        ledger.reservationModel.insertMany =
                            originalInsert;
                    }

                    assert.equal(

                        await ledger.attemptModel.countDocuments({

                            firstNumber: 401
                        }),

                        0
                    );

                    assert.equal(

                        await ledger.reservationModel.countDocuments({

                            number: {

                                $gte: 401,

                                $lte: 403
                            }
                        }),

                        0
                    );
                }
            );

        } finally {

            try {

                if (cleanupAllowed) {

                    guard();

                    for (const name of collections) {

                        assert.match(

                            name,

                            /^nfce_invalidation_(reservation|attempt)_test_[a-f0-9]{24}$/
                        );

                        const found =
                            await connection.db.listCollections({

                                name

                            }).toArray();

                        if (found.length === 1) {

                            await connection.db.collection(name)
                                .drop();
                        }
                    }

                    console.log(

                        "[OK] Colecoes de inutilizacao removidas"
                    );
                }

            } finally {

                await mongoose.disconnect();
            }
        }
    }
);


const {

    prepareNativeInvalidation,

    interpretNativeInvalidation,

    createNativeInvalidationAdapter

} = require("../services/fiscal/acbrNativeInvalidation");

function nativeResponse(xml = responseFixture()) {

    return [

        "[Inutilizacao]",

        "TpAmb=2",

        "CStat=102",

        "CUF=33",

        "NProt=133260000000001",

        "XML=" + xml

    ].join("\n");
}

function interpretNative(response) {

    return interpretNativeInvalidation({

        request:
            prepareExperimentalInvalidation(fixture()),

        response,

        experimentalInvalidationTest: true
    });
}

test("Adaptador prepara parametros de inutilizacao", () => {

    const result =
        prepareNativeInvalidation(fixture());

    assert.deepEqual(result.parameters, {

        cnpj: "11222333000181",

        justification:
            fixture().justification,

        year: 2026,

        documentModel: 65,

        series: 1,

        firstNumber: 101,

        lastNumber: 103
    });

    assert.equal(result.transmitted, false);

    assert.equal(result.nativeExecutionEnabled, false);
});

test("Adaptador nativo bloqueia transmissao real", async () => {

    const adapter =
        createNativeInvalidationAdapter();

    await assert.rejects(

        () => adapter.send(fixture()),

        { code: "NFCE_REAL_INVALIDATION_DISABLED" }
    );
});

test("Protocolo nativo completo confirma somente simulacao", () => {

    const result =
        interpretNative(nativeResponse());

    assert.equal(

        result.status,

        "simulated_invalidated"
    );

    assert.equal(result.nativeResponseInterpreted, true);

    assert.equal(result.providerVerified, false);

    assert.equal(result.invalidated, false);
});

test("Codigo 102 nativo sem XML nao confirma inutilizacao", () => {

    const result = interpretNative(

        "[Inutilizacao]\nTpAmb=2\nCUF=33\nCStat=102"
    );

    assert.equal(result.status, "unknown");
});

test("Ambiente nativo divergente bloqueado", () => {

    const result = interpretNative(

        nativeResponse().replace(

            "TpAmb=2",

            "TpAmb=1"
        )
    );

    assert.equal(result.status, "unknown");
});

test("Protocolo nativo divergente bloqueado", () => {

    const result = interpretNative(

        nativeResponse().replace(

            "NProt=133260000000001",

            "NProt=133260000000002"
        )
    );

    assert.equal(result.status, "unknown");
});

test("Codigo nativo divergente do XML bloqueado", () => {

    const result = interpretNative(

        nativeResponse().replace(

            "CStat=102",

            "CStat=206"
        )
    );

    assert.equal(result.status, "unknown");
});

test("Campos duplicados no retorno nativo bloqueados", () => {

    const result = interpretNative(

        nativeResponse() + "\nCStat=102"
    );

    assert.equal(result.status, "unknown");
});

test("XML de outra faixa nao confirma inutilizacao", () => {

    const xml = responseFixture().replace(

        "<nNFFin>103</nNFFin>",

        "<nNFFin>104</nNFFin>"
    );

    assert.equal(

        interpretNative(nativeResponse(xml)).status,

        "unknown"
    );
});

test("Timeout nativo nao permite reenvio", () => {

    const result =
        interpretNative("");

    assert.equal(result.status, "unknown");

    assert.equal(result.automaticRetry, false);
});

// =====================================
// TESTE REAL DOS SCHEMAS INSTALADOS
// =====================================

test(

    "XML de inutilizacao possui estrutura compativel com XSD instalado",

    {

        skip:
            process.env.NFCE_INVALIDATION_NATIVE_TEST !== "true",

        timeout: 30000
    },

    () => {

        const path = require("node:path");

        const os = require("node:os");

        const { spawnSync } =
            require("node:child_process");

        const {

            getAcbrPaths,

            validateAcbrInstallation

        } = require("../services/fiscal/acbrConfiguration");

        const {

            buildFiscalProcessEnvironment

        } = require("../services/fiscal/acbrProcess");

        const paths = getAcbrPaths(

            "C:\\Eskimo\\Fiscal\\ACBr"
        );

        validateAcbrInstallation(paths);

        const request =
            prepareExperimentalInvalidation(fixture());

        // Assinatura ficticia exclusivamente
        // para verificar a estrutura do XSD.
        //
        // Nao e uma assinatura criptografica
        // e nao representa certificado valido.

        const ds = "http://www.w3.org/2000/09/xmldsig#";

        const algorithms = {

            canonicalization:
                "http://www.w3.org/TR/2001/REC-xml-c14n-20010315",

            signature:
                ds + "rsa-sha1",

            enveloped:
                ds + "enveloped-signature",

            digest:
                ds + "sha1"
        };

        const signature = [

            '<Signature xmlns="' + ds + '">',

            "<SignedInfo>",

            '<CanonicalizationMethod Algorithm="' +
                algorithms.canonicalization + '"/>',

            '<SignatureMethod Algorithm="' +
                algorithms.signature + '"/>',

            '<Reference URI="#' +
                request.requestId + '">',

            "<Transforms>",

            '<Transform Algorithm="' +
                algorithms.enveloped + '"/>',

            '<Transform Algorithm="' +
                algorithms.canonicalization + '"/>',

            "</Transforms>",

            '<DigestMethod Algorithm="' +
                algorithms.digest + '"/>',

            "<DigestValue>" +

                Buffer.alloc(20, 1).toString("base64") +

            "</DigestValue>",

            "</Reference>",

            "</SignedInfo>",

            "<SignatureValue>" +

                Buffer.alloc(256, 1).toString("base64") +

            "</SignatureValue>",

            "<KeyInfo><X509Data><X509Certificate>" +

                Buffer.alloc(1024, 1).toString("base64") +

            "</X509Certificate></X509Data></KeyInfo>",

            "</Signature>"

        ].join("");

        const structuralFixture = request.xml.replace(

            "</inutNFe>",

            signature + "</inutNFe>"
        );

        const payload = Buffer.from(

            JSON.stringify({

                schemaDirectory:
                    paths.schemaDirectory,

                requestXml: structuralFixture,

                responseXml: responseFixture()
            }),

            "utf8"

        ).toString("base64");

        const env =
            buildFiscalProcessEnvironment(os.tmpdir());

        const executable = path.join(

            env.SystemRoot,

            "System32",

            "WindowsPowerShell",

            "v1.0",

            "powershell.exe"
        );

        const execution = spawnSync(

            executable,

            [

                "-NoLogo",

                "-NoProfile",

                "-NonInteractive",

                "-ExecutionPolicy",

                "Bypass",

                "-File",

                path.join(
                    __dirname,
                    "validateNfceInvalidation.ps1"
                )
            ],

            {

                input: payload,

                encoding: "utf8",

                env,

                windowsHide: true,

                timeout: 20000,

                maxBuffer: 65536
            }
        );

        if (execution.error) {

            throw execution.error;
        }

        assert.equal(

            execution.status,

            0,

            execution.stderr
        );

        const result =
            JSON.parse(execution.stdout.trim());

        assert.equal(

            result.requestStructureValidated,

            true
        );

        assert.equal(

            result.responseStructureValidated,

            true
        );

        assert.equal(

            result.invalidStructureRejected,

            true
        );

        assert.equal(result.signatureVerified, false);

        assert.equal(result.transmitted, false);

        console.log("[OK] XSD de solicitacao validado");

        console.log("[OK] XSD de retorno validado");

        console.log("[OK] XML incompleto rejeitado");

        console.log("[OK] Assinatura ficticia sem validade fiscal");
    }
);

// =====================================
// DISPONIBILIDADE REAL DA BIBLIOTECA
// =====================================

test(

    "ACBr disponivel para futura integracao de inutilizacao",

    {

        skip:
            process.env.NFCE_INVALIDATION_NATIVE_TEST !== "true",

        timeout: 60000
    },

    async () => {

        const {

            runAcbrHealthCheck

        } = require("../services/fiscal/acbrProcess");

        const health =
            await runAcbrHealthCheck();

        assert.equal(health.available, true);

        assert.equal(

            health.environment,

            "homologation"
        );

        assert.equal(health.documentModel, 65);

        assert.equal(health.emissionEnabled, false);

        const ACBr = require(

            "@projetoacbr/acbrlib-nfe-node/dist/src"

        ).default;

        assert.equal(

            typeof ACBr.prototype.inutilizar,

            "function"
        );

        console.log("[OK] ACBr inicializado em processo isolado");

        console.log("[OK] Metodo de inutilizacao disponivel");

        console.log("[OK] Metodo de inutilizacao nao executado");
    }
);

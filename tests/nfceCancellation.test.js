
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const {
    prepareExperimentalCancellation,
    interpretExperimentalCancellation
} = require("../services/fiscal/nfceCancellation");

const STORE = "111111111111111111111111";

const DOCUMENT = "222222222222222222222222";

const OWNER = "333333333333333333333333";

const KEY =
    "33261211222333000181650010000000011123456780";

const NS =
    "http://www.portalfiscal.inf.br/nfe";

const DIGEST =
    Buffer.alloc(20, 1).toString("base64");

function fixture() {

    const signedXml =

        '<NFe xmlns="' + NS + '">' +

        '<infNFe Id="NFe' + KEY + '"/>' +

        '<Signature xmlns="http://www.w3.org/2000/09/xmldsig#">' +

        "<SignedInfo>" +

        '<Reference URI="#NFe' + KEY + '">' +

        "<DigestValue>" +

        DIGEST +

        "</DigestValue>" +

        "</Reference>" +

        "</SignedInfo>" +

        "</Signature>" +

        "</NFe>";

    const xmlHash = crypto

        .createHash("sha256")

        .update(signedXml, "utf8")

        .digest("hex");

    const protocolXml =

        '<protNFe xmlns="' + NS + '" versao="4.00">' +

        "<infProt>" +

        "<tpAmb>2</tpAmb>" +

        "<chNFe>" + KEY + "</chNFe>" +

        "<dhRecbto>2026-12-13T11:00:00-03:00</dhRecbto>" +

        "<nProt>133260000000001</nProt>" +

        "<digVal>" + DIGEST + "</digVal>" +

        "<cStat>100</cStat>" +

        "</infProt>" +

        "</protNFe>";

    return {

        storeId: STORE,

        actor: {

            userId: OWNER,

            storeId: STORE,

            role: "owner"
        },

        document: {

            _id: DOCUMENT,

            store: STORE,

            environment: "homologation",

            documentModel: 65,

            status: "signed_offline",

            signatureVerified: true,

            schemaValidated: true,

            emissionEnabled: false,

            accessKey: KEY,

            signedXml,

            xmlHash
        },

        transmission: {

            store: STORE,

            documentId: DOCUMENT,

            environment: "homologation",

            simulation: true,

            status: "authorized",

            cStat: 100,

            accessKey: KEY,

            xmlHash,

            protocol: "133260000000001",

            receivedAt:
                "2026-12-13T11:00:00-03:00",

            protocolXml
        },

        merchandiseCirculated: false,

        justification:
            "Venda registrada incorretamente antes da entrega",

        requestedAt:
            "2026-12-13T11:15:00-03:00",

        experimentalCancellationTest: true
    };
}

function responseFixture(cStat = 135) {

    return (

        '<retEvento xmlns="' + NS + '" versao="1.00">' +

        "<infEvento>" +

        "<tpAmb>2</tpAmb>" +

        "<cOrgao>33</cOrgao>" +

        "<chNFe>" + KEY + "</chNFe>" +

        "<tpEvento>110111</tpEvento>" +

        "<nSeqEvento>1</nSeqEvento>" +

        "<cStat>" + cStat + "</cStat>" +

        "<nProt>133260000000002</nProt>" +

        "<dhRegEvento>2026-12-13T11:15:02-03:00</dhRegEvento>" +

        "</infEvento>" +

        "</retEvento>"
    );
}

test("Evento de cancelamento experimental preparado", () => {

    const result =
        prepareExperimentalCancellation(fixture());

    assert.equal(result.eventType, "110111");

    assert.equal(result.eventSequence, 1);

    assert.equal(
        result.eventId,
        "ID110111" + KEY + "01"
    );

    assert.match(
        result.xml,
        /<nProt>133260000000001<\/nProt>/
    );

    assert.equal(result.status, "prepared");

    assert.equal(result.cancelled, false);

    assert.equal(result.transmitted, false);
});

test("Evento deterministico para a mesma solicitacao", () => {

    const input = fixture();

    assert.equal(

        prepareExperimentalCancellation(input)
            .requestHash,

        prepareExperimentalCancellation(input)
            .requestHash
    );
});

test("Funcionario nao pode cancelar documento fiscal", () => {

    const input = fixture();

    input.actor.role = "employee";

    assert.throws(

        () => prepareExperimentalCancellation(input),

        { code: "NFCE_CANCEL_PERMISSION_DENIED" }
    );
});

test("Proprietario de outra unidade bloqueado", () => {

    const input = fixture();

    input.actor.storeId =
        "444444444444444444444444";

    assert.throws(

        () => prepareExperimentalCancellation(input),

        { code: "NFCE_CANCEL_STORE_MISMATCH" }
    );
});

test("Documento de outra unidade bloqueado", () => {

    const input = fixture();

    input.document.store =
        "444444444444444444444444";

    assert.throws(

        () => prepareExperimentalCancellation(input),

        { code: "NFCE_CANCEL_STORE_MISMATCH" }
    );
});

test("Documento sem autorizacao bloqueado", () => {

    const input = fixture();

    input.transmission.status = "unknown";

    assert.throws(

        () => prepareExperimentalCancellation(input),

        { code: "NFCE_CANCEL_AUTHORIZATION_REQUIRED" }
    );
});

test("Autorizacao real bloqueada no fluxo experimental", () => {

    const input = fixture();

    input.transmission.simulation = false;

    assert.throws(

        () => prepareExperimentalCancellation(input),

        { code: "NFCE_CANCEL_AUTHORIZATION_REQUIRED" }
    );
});

test("Mercadoria circulada bloqueia cancelamento", () => {

    const input = fixture();

    input.merchandiseCirculated = true;

    assert.throws(

        () => prepareExperimentalCancellation(input),

        { code: "NFCE_CANCEL_MERCHANDISE_CIRCULATED" }
    );
});

test("Circulacao desconhecida bloqueia cancelamento", () => {

    const input = fixture();

    delete input.merchandiseCirculated;

    assert.throws(

        () => prepareExperimentalCancellation(input),

        { code: "NFCE_CANCEL_MERCHANDISE_CIRCULATED" }
    );
});

test("Prazo exato de trinta minutos aceito", () => {

    const input = fixture();

    input.requestedAt =
        "2026-12-13T11:30:00-03:00";

    assert.equal(

        prepareExperimentalCancellation(input).status,

        "prepared"
    );
});

test("Prazo superior a trinta minutos bloqueado", () => {

    const input = fixture();

    input.requestedAt =
        "2026-12-13T11:30:01-03:00";

    assert.throws(

        () => prepareExperimentalCancellation(input),

        { code: "NFCE_CANCEL_DEADLINE_EXCEEDED" }
    );
});

test("Data anterior a autorizacao bloqueada", () => {

    const input = fixture();

    input.requestedAt =
        "2026-12-13T10:59:59-03:00";

    assert.throws(

        () => prepareExperimentalCancellation(input),

        { code: "NFCE_CANCEL_DATE_INVALID" }
    );
});

test("Justificativa curta bloqueada", () => {

    const input = fixture();

    input.justification = "Erro";

    assert.throws(

        () => prepareExperimentalCancellation(input),

        { code: "NFCE_CANCEL_JUSTIFICATION_INVALID" }
    );
});

test("Justificativa longa bloqueada", () => {

    const input = fixture();

    input.justification = "A".repeat(256);

    assert.throws(

        () => prepareExperimentalCancellation(input),

        { code: "NFCE_CANCEL_JUSTIFICATION_INVALID" }
    );
});

test("Caracteres especiais escapados na justificativa", () => {

    const input = fixture();

    input.justification =
        "Erro entre produtos A & B <teste>";

    const result =
        prepareExperimentalCancellation(input);

    assert.match(result.xml, /&amp;/);

    assert.match(result.xml, /&lt;teste&gt;/);
});

test("Protocolo divergente bloqueado", () => {

    const input = fixture();

    input.transmission.protocol =
        "133260000000009";

    assert.throws(

        () => prepareExperimentalCancellation(input),

        { code: "NFCE_CANCEL_PROTOCOL_MISMATCH" }
    );
});

test("XML original alterado bloqueado", () => {

    const input = fixture();

    input.document.signedXml += " ";

    assert.throws(

        () => prepareExperimentalCancellation(input),

        { code: "NFCE_CANCEL_DOCUMENT_INTEGRITY" }
    );
});

test("Cancelamento existente bloqueia nova solicitacao", () => {

    const input = fixture();

    input.existingCancellation = {

        status: "awaiting_result"
    };

    assert.throws(

        () => prepareExperimentalCancellation(input),

        { code: "NFCE_CANCEL_ALREADY_REQUESTED" }
    );
});

test("Ambiente de producao bloqueado", () => {

    const input = fixture();

    input.document.environment = "production";

    assert.throws(

        () => prepareExperimentalCancellation(input),

        { code: "NFCE_CANCEL_DOCUMENT_INVALID" }
    );
});

test("Modo experimental obrigatorio", () => {

    const input = fixture();

    input.experimentalCancellationTest = false;

    assert.throws(

        () => prepareExperimentalCancellation(input),

        { code: "NFCE_CANCEL_TEST_REQUIRED" }
    );
});

function interpret(xml) {

    return interpretExperimentalCancellation({

        request:
            prepareExperimentalCancellation(fixture()),

        responseXml: xml,

        experimentalCancellationTest: true
    });
}

test("Evento 135 completo confirma apenas simulacao", () => {

    const result =
        interpret(responseFixture());

    assert.equal(
        result.status,
        "simulated_cancelled"
    );

    assert.equal(result.simulatedCancellation, true);

    assert.equal(result.cancelled, false);

    assert.equal(result.transmitted, false);

    assert.equal(result.emissionEnabled, false);
});

test("Evento 136 sem vinculo nao confirma cancelamento", () => {

    const result =
        interpret(responseFixture(136));

    assert.equal(result.status, "review_required");

    assert.equal(result.simulatedCancellation, false);
});

test("Duplicidade exige reconciliacao", () => {

    const result =
        interpret(responseFixture(573));

    assert.equal(result.status, "review_required");

    assert.equal(result.automaticRetry, false);

    assert.equal(result.cancelled, false);
});

test("Retorno sem protocolo permanece desconhecido", () => {

    const xml = responseFixture().replace(

        /<nProt>.*?<\/nProt>/,

        ""
    );

    assert.equal(
        interpret(xml).status,
        "unknown"
    );
});

test("Retorno de outra chave rejeitado", () => {

    const xml = responseFixture().replace(

        KEY,

        "9".repeat(44)
    );

    assert.equal(
        interpret(xml).status,
        "unknown"
    );
});

test("Retorno de producao rejeitado", () => {

    const xml = responseFixture().replace(

        "<tpAmb>2</tpAmb>",

        "<tpAmb>1</tpAmb>"
    );

    assert.equal(
        interpret(xml).status,
        "unknown"
    );
});

test("Resposta vazia nao permite reenvio automatico", () => {

    const result = interpret("");

    assert.equal(result.status, "unknown");

    assert.equal(result.automaticRetry, false);
});

test("XML com entidades externas rejeitado", () => {

    const result = interpret(

        '<!DOCTYPE retEvento [<!ENTITY x SYSTEM "file:///teste">]>' +

        responseFixture()
    );

    assert.equal(result.status, "unknown");
});

test("Alteracao da solicitacao bloqueia interpretacao", () => {

    const request =
        prepareExperimentalCancellation(fixture());

    request.justification = "JUSTIFICATIVA ALTERADA";

    assert.throws(

        () => interpretExperimentalCancellation({

            request,

            responseXml: responseFixture(),

            experimentalCancellationTest: true
        }),

        { code: "NFCE_CANCEL_REQUEST_INTEGRITY" }
    );
});

test("Cancelamento fiscal nao modifica pagamento ou estoque", () => {

    const input = fixture();

    const before =
        JSON.stringify(input);

    prepareExperimentalCancellation(input);

    assert.equal(
        JSON.stringify(input),
        before
    );
});


// =====================================
// PERSISTENCIA EXPERIMENTAL
// =====================================

const mongoose = require("mongoose");

const {
    createExperimentalCancellationLedger
} = require("../services/fiscal/nfceCancellationLedger");

const {
    fiscalCancellationAttemptSchema
} = require("../models/fiscalCancellationAttempts");

test("XML e justificativa nao aparecem em consultas padrao", () => {

    for (const path of [

        "requestXml",

        "responseXml",

        "justification"

    ]) {

        assert.equal(

            fiscalCancellationAttemptSchema
                .path(path)
                .options.select,

            false
        );
    }
});

test("Identificacao e auditoria sao imutaveis no modelo", () => {

    for (const path of [

        "store",

        "documentId",

        "actorId",

        "requestHash",

        "requestXmlHash",

        "responseHash",

        "authorizationProtocol",

        "status",

        "justification"

    ]) {

        assert.equal(

            fiscalCancellationAttemptSchema
                .path(path)
                .options.immutable,

            true
        );
    }
});

test("Colecao possui indices unicos obrigatorios", () => {

    const indexes =
        fiscalCancellationAttemptSchema.indexes();

    for (const name of [

        "fiscal_cancellation_document_unique",

        "fiscal_cancellation_key_unique"

    ]) {

        const index = indexes.find(

            item => item[1].name === name
        );

        assert.ok(index);

        assert.equal(index[1].unique, true);
    }
});

test("Persistencia fora do banco de aprovacao bloqueada", () => {

    assert.throws(

        () => createExperimentalCancellationLedger({

            connection: {

                readyState: 1,

                name: "eskimo_production",

                host: "127.0.0.1"
            },

            runId: crypto.randomBytes(12).toString("hex")
        }),

        { code: "FISCAL_APPROVAL_ENVIRONMENT_REQUIRED" }
    );
});

test(

    "Persistencia de cancelamento no MongoDB isolado",

    {
        skip:
            process.env.NFCE_CANCELLATION_LEDGER_DB_TEST !==
                "true"
    },

    async t => {

        const {
            isFiscalApprovalConfiguration,

            isApprovalEnvironment

        } = require("../config/environment");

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

        const collectionName =
            "nfce_cancellation_test_" + runId;

        let cleanupAllowed = false;

        try {

            assert.equal(

                isApprovalEnvironment(

                    connection,

                    "FISCAL_CERTIFICATE_TEST_ENABLED"
                ),

                true
            );

            const existingCollections =
                await connection.db.listCollections({

                    name: collectionName

                }).toArray();

            assert.equal(
                existingCollections.length,
                0
            );

            cleanupAllowed = true;

            const ledger =
                createExperimentalCancellationLedger({

                    connection,

                    runId
                });

            await ledger.ensureIndexes();

            const input = {

                ...fixture(),

                responseXml: responseFixture()
            };

            let first;

            await t.test(

                "Solicitacoes simultaneas geram apenas um registro",

                async () => {

                    const records = await Promise.all(

                        Array.from(

                            { length: 5 },

                            () => ledger.recordSimulation(input)
                        )
                    );

                    first = records[0];

                    for (const record of records) {

                        assert.equal(

                            record.cancellationId,

                            first.cancellationId
                        );
                    }

                    const count =
                        await connection.db

                            .collection(collectionName)

                            .countDocuments();

                    assert.equal(count, 1);

                    assert.equal(

                        first.status,

                        "simulated_cancelled"
                    );

                    assert.equal(first.cancelled, false);

                    assert.equal(first.transmitted, false);
                }
            );

            await t.test(

                "Repeticao nao modifica protocolo registrado",

                async () => {

                    const repeated =
                        await ledger.recordSimulation({

                            ...input,

                            responseXml:
                                responseFixture(573)
                        });

                    assert.deepEqual(
                        repeated,
                        first
                    );
                }
            );

            await t.test(

                "Nova justificativa para a mesma nota gera conflito",

                async () => {

                    await assert.rejects(

                        () => ledger.recordSimulation({

                            ...input,

                            justification:
                                "Outra justificativa para cancelamento"
                        }),

                        { code: "NFCE_CANCEL_LEDGER_CONFLICT" }
                    );
                }
            );

            await t.test(

                "Responsavel e XML original preservados na auditoria",

                async () => {

                    const raw =
                        await connection.db

                            .collection(collectionName)

                            .findOne({});

                    assert.equal(

                        String(raw.actorId),

                        input.actor.userId
                    );

                    assert.equal(

                        raw.justification,

                        input.justification
                    );

                    assert.equal(

                        raw.documentXmlHash,

                        input.document.xmlHash
                    );

                    assert.equal(

                        raw.requestXmlHash,

                        crypto.createHash("sha256")

                            .update(raw.requestXml, "utf8")

                            .digest("hex")
                    );

                    assert.equal(

                        raw.responseHash,

                        crypto.createHash("sha256")

                            .update(raw.responseXml, "utf8")

                            .digest("hex")
                    );
                }
            );

            await t.test(

                "Consulta nao apresenta XML ou justificativa",

                async () => {

                    const summary =
                        await ledger.getSummary({

                            storeId: STORE,

                            documentId: DOCUMENT,

                            actor: input.actor
                        });

                    assert.deepEqual(
                        summary,
                        first
                    );

                    for (const field of [

                        "requestXml",

                        "responseXml",

                        "justification"

                    ]) {

                        assert.equal(

                            Object.hasOwn(summary, field),

                            false
                        );
                    }
                }
            );

            await t.test(

                "Funcionario nao consulta registro fiscal experimental",

                async () => {

                    await assert.rejects(

                        () => ledger.getSummary({

                            storeId: STORE,

                            documentId: DOCUMENT,

                            actor: {

                                ...input.actor,

                                role: "employee"
                            }
                        }),

                        { code: "NFCE_CANCEL_PERMISSION_DENIED" }
                    );
                }
            );

            await t.test(

                "Consulta de outra unidade nao recupera cancelamento",

                async () => {

                    const otherStore =
                        "444444444444444444444444";

                    const result =
                        await ledger.getSummary({

                            storeId: otherStore,

                            documentId: DOCUMENT,

                            actor: {

                                ...input.actor,

                                storeId: otherStore
                            }
                        });

                    assert.equal(result, null);
                }
            );

        } finally {

            try {

                if (cleanupAllowed) {

                    assert.equal(

                        isApprovalEnvironment(

                            connection,

                            "FISCAL_CERTIFICATE_TEST_ENABLED"
                        ),

                        true
                    );

                    assert.match(

                        collectionName,

                        /^nfce_cancellation_test_[a-f0-9]{24}$/
                    );

                    const collections =
                        await connection.db.listCollections({

                            name: collectionName

                        }).toArray();

                    if (collections.length === 1) {

                        await connection.db

                            .collection(collectionName)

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


// =====================================
// RECONCILIACAO DE EVENTOS
// =====================================

const {

    interpretExperimentalNativeResponse,

    reconcileExperimentalCancellation

} = require("../services/fiscal/nfceCancellationRecovery");

function recoveryRequest() {

    return prepareExperimentalCancellation(
        fixture()
    );
}

function batchFixture(event = responseFixture()) {

    return (

        '<retEnvEvento xmlns="' + NS + '" versao="1.00">' +

        "<idLote>1</idLote>" +

        "<tpAmb>2</tpAmb>" +

        "<cOrgao>33</cOrgao>" +

        "<cStat>128</cStat>" +

        event +

        "</retEnvEvento>"
    );
}

function processedEventFixture(request) {

    return (

        '<procEventoNFe xmlns="' + NS + '" versao="1.00">' +

        request.xml +

        responseFixture() +

        "</procEventoNFe>"
    );
}

function nativeResponse(request, responseXml) {

    return interpretExperimentalNativeResponse({

        request,

        responseXml,

        experimentalCancellationTest: true
    });
}

function unresolvedResponse(request) {

    return nativeResponse(
        request,
        responseFixture(573)
    );
}

test("Retorno individual permanece compativel", () => {

    const result = nativeResponse(

        recoveryRequest(),

        responseFixture()
    );

    assert.equal(
        result.status,
        "simulated_cancelled"
    );

    assert.equal(
        result.responseSource,
        "individual_event"
    );
});

test("Lote processado com evento 135 confirmado em simulacao", () => {

    const result = nativeResponse(

        recoveryRequest(),

        batchFixture()
    );

    assert.equal(
        result.status,
        "simulated_cancelled"
    );

    assert.equal(
        result.responseSource,
        "event_batch"
    );

    assert.equal(result.cancelled, false);

    assert.equal(result.transmitted, false);
});

test("Codigo 128 sozinho nao confirma cancelamento", () => {

    const result = nativeResponse(

        recoveryRequest(),

        batchFixture("")
    );

    assert.equal(result.status, "unknown");
});

test("Lote com evento 136 exige revisao", () => {

    const result = nativeResponse(

        recoveryRequest(),

        batchFixture(responseFixture(136))
    );

    assert.equal(
        result.status,
        "review_required"
    );
});

test("Lote de producao bloqueado", () => {

    const result = nativeResponse(

        recoveryRequest(),

        batchFixture().replace(

            "<tpAmb>2</tpAmb>",

            "<tpAmb>1</tpAmb>"
        )
    );

    assert.equal(result.status, "unknown");
});

test("Lote com retorno duplicado rejeitado", () => {

    const result = nativeResponse(

        recoveryRequest(),

        batchFixture(

            responseFixture() +

            responseFixture()
        )
    );

    assert.equal(result.status, "unknown");
});

test("Lote sem codigo de processamento valido bloqueado", () => {

    const result = nativeResponse(

        recoveryRequest(),

        batchFixture().replace(

            "<cStat>128</cStat>",

            "<cStat>135</cStat>"
        )
    );

    assert.equal(result.status, "unknown");
});

test("Evento processado preserva identidade original", () => {

    const request =
        recoveryRequest();

    const xml =
        processedEventFixture(request);

    const result =
        nativeResponse(request, xml);

    assert.equal(
        result.status,
        "simulated_cancelled"
    );

    assert.equal(
        result.responseSource,
        "processed_event"
    );

    assert.equal(

        result.originalResponseHash,

        crypto.createHash("sha256")

            .update(xml, "utf8")

            .digest("hex")
    );
});

test("Evento recuperado com justificativa divergente bloqueado", () => {

    const request =
        recoveryRequest();

    const xml =
        processedEventFixture(request).replace(

            request.justification,

            "JUSTIFICATIVA DIVERGENTE"
        );

    assert.equal(

        nativeResponse(request, xml).status,

        "unknown"
    );
});

test("Evento recuperado com protocolo original divergente bloqueado", () => {

    const request =
        recoveryRequest();

    const xml =
        processedEventFixture(request).replace(

            "<nProt>133260000000001</nProt>",

            "<nProt>133260000000009</nProt>"
        );

    assert.equal(

        nativeResponse(request, xml).status,

        "unknown"
    );
});

test("Evento recuperado com identificador divergente bloqueado", () => {

    const request =
        recoveryRequest();

    const xml =
        processedEventFixture(request).replace(

            request.eventId,

            "ID110111" + "9".repeat(44) + "01"
        );

    assert.equal(

        nativeResponse(request, xml).status,

        "unknown"
    );
});

test("Duplicidade pode ser reconciliada com evento processado", () => {

    const request =
        recoveryRequest();

    const previous =
        unresolvedResponse(request);

    const result =
        reconcileExperimentalCancellation({

            request,

            previous,

            recoveredXml:
                processedEventFixture(request),

            experimentalCancellationTest: true
        });

    assert.equal(
        result.reconciliationStatus,
        "simulated_recovered"
    );

    assert.equal(result.recovered, true);

    assert.equal(result.simulatedCancellation, true);

    assert.equal(result.cancelled, false);

    assert.equal(result.automaticRetry, false);
});

test("Timeout pode ser reconciliado sem novo envio", () => {

    const request =
        recoveryRequest();

    const previous =
        nativeResponse(request, "");

    const result =
        reconcileExperimentalCancellation({

            request,

            previous,

            recoveredXml:
                processedEventFixture(request),

            experimentalCancellationTest: true
        });

    assert.equal(result.recovered, true);

    assert.equal(result.transmitted, false);

    assert.equal(result.automaticRetry, false);
});

test("Protocolo isolado nao permite reconciliacao", () => {

    const request =
        recoveryRequest();

    const result =
        reconcileExperimentalCancellation({

            request,

            previous:
                unresolvedResponse(request),

            recoveredXml:
                responseFixture(),

            experimentalCancellationTest: true
        });

    assert.equal(result.recovered, false);

    assert.equal(
        result.reconciliationStatus,
        "unresolved"
    );

    assert.equal(
        result.status,
        "review_required"
    );
});

test("Reconciliacao de outra unidade bloqueada", () => {

    const request =
        recoveryRequest();

    const previous =
        unresolvedResponse(request);

    previous.storeId =
        "444444444444444444444444";

    assert.throws(

        () => reconcileExperimentalCancellation({

            request,

            previous,

            recoveredXml:
                processedEventFixture(request),

            experimentalCancellationTest: true
        }),

        {
            code:
                "NFCE_CANCEL_RECOVERY_CONTEXT_MISMATCH"
        }
    );
});

test("Evento ja confirmado nao pode ser reconciliado novamente", () => {

    const request =
        recoveryRequest();

    const previous =
        nativeResponse(request, responseFixture());

    assert.throws(

        () => reconcileExperimentalCancellation({

            request,

            previous,

            recoveredXml:
                processedEventFixture(request),

            experimentalCancellationTest: true
        }),

        {
            code:
                "NFCE_CANCEL_RECOVERY_STATE_INVALID"
        }
    );
});

test("Reconciliacao preserva resultado original da auditoria", () => {

    const request =
        recoveryRequest();

    const previous =
        unresolvedResponse(request);

    const before =
        JSON.stringify(previous);

    reconcileExperimentalCancellation({

        request,

        previous,

        recoveredXml:
            processedEventFixture(request),

        experimentalCancellationTest: true
    });

    assert.equal(

        JSON.stringify(previous),

        before
    );
});

test("Integracao experimental nao comprova assinatura ou provedor real", () => {

    const request =
        recoveryRequest();

    const result =
        nativeResponse(

            request,

            processedEventFixture(request)
        );

    assert.equal(result.providerVerified, false);

    assert.equal(result.eventSignatureVerified, false);

    assert.equal(result.nativeTransmissionEnabled, false);

    assert.equal(result.emissionEnabled, false);

    assert.equal(result.cancelled, false);
});


// =====================================
// ACBR NATIVO - CANCELAMENTO OFFLINE
// =====================================

const {

    validateAccessKey,

    buildEventBatch,

    createNativeCancellationAdapter

} = require("../services/fiscal/acbrNativeCancellation");

function nativeCancellationFixture() {

    const input = fixture();

    const oldKey =
        input.document.accessKey;

    const base =
        oldKey.slice(0, 43);

    let sum = 0;
    let weight = 2;

    for (let i = 42; i >= 0; i--) {

        sum += Number(base[i]) * weight;

        weight = weight === 9

            ? 2

            : weight + 1;
    }

    let digit = 11 - (sum % 11);

    if (digit >= 10) {

        digit = 0;
    }

    const key =
        base + String(digit);

    input.document.accessKey = key;

    input.transmission.accessKey = key;

    input.document.signedXml =
        input.document.signedXml.replaceAll(
            oldKey,
            key
        );

    input.transmission.protocolXml =
        input.transmission.protocolXml.replaceAll(
            oldKey,
            key
        );

    input.document.xmlHash = crypto

        .createHash("sha256")

        .update(
            input.document.signedXml,
            "utf8"
        )

        .digest("hex");

    input.transmission.xmlHash =
        input.document.xmlHash;

    return input;
}

function fakeCancellationAcbr(options = {}) {

    const calls = [];

    const settings = {

        "NFe.Ambiente": "1",

        "NFe.ModeloDF": "1",

        "NFe.FormaEmissao": "0",

        "DFe.UF": "RJ",

        ...options.settings
    };

    return {

        calls,

        configLerValor(section, field) {

            return settings[
                section + "." + field
            ];
        },

        getHandle() {

            return 1;
        },

        LIB_LimparListaEventos() {

            calls.push("clear");

            return options.clearCode ?? 0;
        },

        LIB_CarregarEventoXML(handle, xml) {

            calls.push("load");

            assert.equal(handle, 1);

            assert.match(
                xml,
                /<envEvento /
            );

            return options.loadCode ?? 0;
        },

        LIB_Cancelar() {

            assert.fail(
                "Cancelamento real proibido"
            );
        },

        LIB_EnviarEvento() {

            assert.fail(
                "Envio real proibido"
            );
        }
    };
}

test("Chave experimental possui digito verificador valido", () => {

    assert.equal(

        validateAccessKey(
            nativeCancellationFixture()
                .document.accessKey
        ),

        true
    );
});

test("Chave fiscal com digito incorreto bloqueada", () => {

    assert.throws(

        () => validateAccessKey(KEY),

        { code: "NFCE_CANCEL_NATIVE_KEY_INVALID" }
    );
});

test("Evento integrado ao lote de cancelamento", () => {

    const request =
        prepareExperimentalCancellation(
            nativeCancellationFixture()
        );

    const xml =
        buildEventBatch(request);

    assert.match(
        xml,
        /<envEvento /
    );

    assert.match(
        xml,
        /<idLote>1<\/idLote>/
    );

    assert.ok(
        xml.includes(request.xml)
    );
});

test("Numero de lote invalido rejeitado", () => {

    const request =
        prepareExperimentalCancellation(
            nativeCancellationFixture()
        );

    assert.throws(

        () => buildEventBatch(request, 0),

        { code: "NFCE_CANCEL_NATIVE_BATCH_INVALID" }
    );
});

test("XML de evento alterado impede carregamento", () => {

    const request =
        prepareExperimentalCancellation(
            nativeCancellationFixture()
        );

    request.xml += " ";

    assert.throws(

        () => buildEventBatch(request),

        { code: "NFCE_CANCEL_REQUEST_INTEGRITY" }
    );
});

test("Adaptador carrega evento e limpa memoria", () => {

    const acbr =
        fakeCancellationAcbr();

    const adapter =
        createNativeCancellationAdapter(acbr);

    const result =
        adapter.prepareOffline(
            nativeCancellationFixture()
        );

    assert.deepEqual(
        acbr.calls,
        ["clear", "load", "clear"]
    );

    assert.equal(result.nativeEventLoaded, true);

    assert.equal(result.signed, false);

    assert.equal(result.transmitted, false);

    assert.equal(result.cancelled, false);
});

test("Ambiente nativo de producao bloqueado", () => {

    const acbr =
        fakeCancellationAcbr({

            settings: {

                "NFe.Ambiente": "0"
            }
        });

    const adapter =
        createNativeCancellationAdapter(acbr);

    assert.throws(

        () => adapter.prepareOffline(
            nativeCancellationFixture()
        ),

        {
            code:
                "NFCE_CANCEL_NATIVE_ENVIRONMENT_INVALID"
        }
    );

    assert.equal(acbr.calls.length, 0);
});

test("Falha de carregamento limpa eventos", () => {

    const acbr =
        fakeCancellationAcbr({

            loadCode: -10
        });

    const adapter =
        createNativeCancellationAdapter(acbr);

    assert.throws(

        () => adapter.prepareOffline(
            nativeCancellationFixture()
        ),

        {
            code:
                "NFCE_CANCEL_NATIVE_LOAD_FAILED"
        }
    );

    assert.deepEqual(

        acbr.calls,

        ["clear", "load", "clear"]
    );
});

test("Adaptador nativo nao permite transmissao", () => {

    const adapter =
        createNativeCancellationAdapter(
            fakeCancellationAcbr()
        );

    assert.throws(

        () => adapter.send(),

        {
            code:
                "NFCE_REAL_CANCELLATION_DISABLED"
        }
    );
});

// =====================================
// TESTE COM A BIBLIOTECA REAL
// =====================================

test(

    "ACBr real carrega evento sem transmitir",

    {
        skip:
            process.env.NFCE_CANCELLATION_NATIVE_TEST !==
                "true"
    },

    () => {

        const fs = require("node:fs");

        const path = require("node:path");

        const os = require("node:os");

        const {

            getAcbrPaths,

            validateAcbrInstallation,

            applyHomologationConfiguration

        } = require("../services/fiscal/acbrConfiguration");

        const {
            isFiscalApprovalConfiguration
        } = require("../config/environment");

        assert.equal(
            isFiscalApprovalConfiguration(),
            true
        );

        assert.equal(
            process.platform,
            "win32"
        );

        assert.equal(
            process.arch,
            "x64"
        );

        const paths =
            getAcbrPaths(
                "C:\\Eskimo\\Fiscal\\ACBr"
            );

        validateAcbrInstallation(paths);

        const oldPath =
            process.env.PATH;

        const oldDirectory =
            process.cwd();

        const directory =
            fs.mkdtempSync(

                path.join(
                    os.tmpdir(),
                    "eskimo-nfce-cancel-"
                )
            );

        let acbr;

        let initialized = false;

        try {

            process.env.PATH = [

                ...paths.dependencies,

                oldPath || ""

            ].join(path.delimiter);

            const ACBrLibNFeMT = require(

                "@projetoacbr/acbrlib-nfe-node/dist/src"

            ).default;

            process.chdir(directory);

            const configPath =
                path.join(
                    directory,
                    "acbrlib.ini"
                );

            fs.writeFileSync(

                configPath,

                "[Principal]\r\n" +

                "LogNivel=0\r\n" +

                "TipoResposta=0\r\n",

                {

                    encoding: "ascii",

                    flag: "wx"
                }
            );

            acbr = new ACBrLibNFeMT(

                paths.libraryPath,

                configPath,

                crypto.randomBytes(16)
                    .toString("hex")
            );

            assert.equal(
                acbr.inicializar(),
                0
            );

            initialized = true;

            applyHomologationConfiguration(

                acbr,

                paths.schemaDirectory
            );

            const adapter =
                createNativeCancellationAdapter(
                    acbr
                );

            const result =
                adapter.prepareOffline(
                    nativeCancellationFixture()
                );

            assert.equal(
                result.nativeEventLoaded,
                true
            );

            assert.equal(
                result.transmitted,
                false
            );

            assert.equal(
                result.cancelled,
                false
            );

            console.log(
                "[OK] ACBr nativo carregou evento fiscal"
            );

            console.log(
                "[OK] Nenhuma transmissao executada"
            );

        } finally {

            try {

                if (initialized) {

                    assert.equal(
                        acbr.finalizar(),
                        0
                    );
                }

            } finally {

                process.chdir(oldDirectory);

                process.env.PATH =
                    oldPath;

                fs.rmSync(

                    directory,

                    {

                        recursive: true,

                        force: true
                    }
                );
            }
        }
    }
);


test("Snapshot fiscal original protegido no modelo", () => {

    const field =
        fiscalCancellationAttemptSchema
            .path("requestSnapshot");

    assert.equal(field.options.select, false);

    assert.equal(field.options.immutable, true);

    assert.equal(field.options.required, true);
});

test(

    "Reconciliacao persistida no MongoDB isolado",

    {

        skip:
            process.env.NFCE_CANCELLATION_LEDGER_DB_TEST
                !== "true"
    },

    async t => {

        const {
            isFiscalApprovalConfiguration,
            isApprovalEnvironment
        } = require("../config/environment");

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

        const originalName =
            "nfce_cancellation_test_" + runId;

        const recoveryName =
            "nfce_cancellation_recovery_test_" + runId;

        let cleanupAllowed = false;

        try {

            assert.equal(

                isApprovalEnvironment(

                    connection,

                    "FISCAL_CERTIFICATE_TEST_ENABLED"
                ),

                true
            );

            for (const name of [

                originalName,

                recoveryName

            ]) {

                const exists =
                    await connection.db.listCollections({

                        name

                    }).toArray();

                assert.equal(exists.length, 0);
            }

            cleanupAllowed = true;

            const ledger =
                createExperimentalCancellationLedger({

                    connection,

                    runId
                });

            const input = fixture();

            const request =
                prepareExperimentalCancellation(input);

            const original =
                await ledger.recordSimulation({

                    ...input,

                    responseXml:
                        responseFixture(573)
                });

            assert.equal(

                original.status,

                "review_required"
            );

            const recoveryInput = {

                storeId: STORE,

                documentId: DOCUMENT,

                actor: input.actor,

                recoveredXml:
                    processedEventFixture(request)
            };

            let recovered;

            await t.test(

                "Protocolo isolado nao gera recuperacao",

                async () => {

                    const result =
                        await ledger.reconcileSimulation({

                            ...recoveryInput,

                            recoveredXml:
                                responseFixture()
                        });

                    assert.equal(result.recovered, false);

                    assert.equal(

                        await ledger.getRecoverySummary(
                            recoveryInput
                        ),

                        null
                    );
                }
            );

            await t.test(

                "Funcionario nao reconcilia cancelamento",

                async () => {

                    await assert.rejects(

                        () => ledger.reconcileSimulation({

                            ...recoveryInput,

                            actor: {

                                ...input.actor,

                                role: "employee"
                            }
                        }),

                        {
                            code:
                                "NFCE_CANCEL_PERMISSION_DENIED"
                        }
                    );
                }
            );

            await t.test(

                "Evento recuperado com justificativa divergente rejeitado",

                async () => {

                    const result =
                        await ledger.reconcileSimulation({

                            ...recoveryInput,

                            recoveredXml:

                                recoveryInput.recoveredXml
                                    .replace(

                                        input.justification,

                                        "JUSTIFICATIVA DIVERGENTE"
                                    )
                        });

                    assert.equal(result.recovered, false);
                }
            );

            await t.test(

                "Cinco recuperacoes simultaneas geram um registro",

                async () => {

                    const results =
                        await Promise.all(

                            Array.from(

                                { length: 5 },

                                () => ledger.reconcileSimulation(
                                    recoveryInput
                                )
                            )
                        );

                    recovered = results[0];

                    for (const result of results) {

                        assert.deepEqual(
                            result,
                            recovered
                        );
                    }

                    assert.equal(

                        await connection.db

                            .collection(recoveryName)

                            .countDocuments(),

                        1
                    );

                    assert.equal(
                        recovered.recovered,
                        true
                    );

                    assert.equal(
                        recovered.cancelled,
                        false
                    );
                }
            );

            await t.test(

                "Tentativa original permanece imutavel",

                async () => {

                    assert.deepEqual(

                        await ledger.getSummary(
                            recoveryInput
                        ),

                        original
                    );
                }
            );

            await t.test(

                "Consulta recupera protocolo sem expor XML",

                async () => {

                    const result =
                        await ledger.getRecoverySummary(
                            recoveryInput
                        );

                    assert.deepEqual(
                        result,
                        recovered
                    );

                    assert.equal(

                        Object.hasOwn(
                            result,
                            "recoveredXml"
                        ),

                        false
                    );
                }
            );

            await t.test(

                "Protocolo recuperado divergente nao substitui evidencia",

                async () => {

                    await assert.rejects(

                        () => ledger.reconcileSimulation({

                            ...recoveryInput,

                            recoveredXml:

                                recoveryInput.recoveredXml
                                    .replace(

                                        "<nProt>133260000000002</nProt>",

                                        "<nProt>133260000000009</nProt>"
                                    )
                        }),

                        {
                            code:
                                "NFCE_CANCEL_RECOVERY_CONFLICT"
                        }
                    );
                }
            );

            await t.test(

                "Recuperacao permanece isolada por unidade",

                async () => {

                    const otherStore =
                        "444444444444444444444444";

                    const result =
                        await ledger.getRecoverySummary({

                            ...recoveryInput,

                            storeId: otherStore,

                            actor: {

                                ...input.actor,

                                storeId: otherStore
                            }
                        });

                    assert.equal(result, null);
                }
            );

            await t.test(

                "Auditoria preserva XML recuperado e seu hash",

                async () => {

                    const record =
                        await connection.db

                            .collection(recoveryName)

                            .findOne({});

                    assert.equal(

                        record.recoveredXmlHash,

                        crypto.createHash("sha256")

                            .update(
                                record.recoveredXml,
                                "utf8"
                            )

                            .digest("hex")
                    );

                    assert.equal(

                        record.previousStatus,

                        "review_required"
                    );

                    assert.equal(

                        String(record.actorId),

                        input.actor.userId
                    );
                }
            );

        } finally {

            try {

                if (cleanupAllowed) {

                    assert.equal(

                        isApprovalEnvironment(

                            connection,

                            "FISCAL_CERTIFICATE_TEST_ENABLED"
                        ),

                        true
                    );

                    for (const name of [

                        originalName,

                        recoveryName

                    ]) {

                        assert.match(

                            name,

                            /^nfce_cancellation_(?:recovery_)?test_[a-f0-9]{24}$/
                        );

                        const exists =
                            await connection.db.listCollections({

                                name

                            }).toArray();

                        if (exists.length === 1) {

                            await connection.db
                                .collection(name)
                                .drop();
                        }
                    }

                    console.log(

                        "[OK] Colecoes de reconciliacao removidas"
                    );
                }

            } finally {

                await mongoose.disconnect();
            }
        }
    }
);

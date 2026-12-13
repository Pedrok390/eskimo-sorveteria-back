
"use strict";

const test = require("node:test");

const assert = require("node:assert/strict");

const crypto = require("node:crypto");

const {

    normalizeContingencyRequest,

    assertBindingMode,

    bindingOperationHash,

    buildQueueSummary

} = require("../services/fiscal/nfceContingencyQueue");

const {
    buildAccessKey
} = require("../services/fiscal/nfceDraft");

const {
    buildContingencyAccessKey
} = require("../services/fiscal/nfceContingency");

const STORE =
    "111111111111111111111111";

const SALE =
    "222222222222222222222222";

function requestFixture() {

    return {

        experimentalContingencyTest: true,

        reason: "sefaz_unavailable",

        justification:
            "Indisponibilidade tecnica simulada"
    };
}

function fixture() {

    const issuedAt =
        "2026-12-13T10:30:00-03:00";

    const binding = {

        _id: "333333333333333333333333",

        store: STORE,

        saleId: SALE,

        orderId: "444444444444444444444444",

        issuerCnpj: "11222333000181",

        operationId:
            "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",

        saleSnapshotHash: "a".repeat(64),

        issuedAt,

        numericCode: "12345678",

        series: 1,

        environment: "homologation",

        emissionType: 9,

        contingencyContext: {

            ...normalizeContingencyRequest(
                requestFixture()
            ),

            startedAt: issuedAt
        },

        experimental: true,

        emissionEnabled: false
    };

    const reservation = {

        _id: "555555555555555555555555",

        store: STORE,

        issuerCnpj: binding.issuerCnpj,

        operationId: binding.operationId,

        operationHash:
            bindingOperationHash(binding),

        environment: "homologation",

        documentModel: 65,

        series: 1,

        number: 10,

        status: "reserved",

        emissionEnabled: false
    };

    const document = {

        _id: "666666666666666666666666",

        store: STORE,

        reservationId: reservation._id,

        operationId: binding.operationId,

        operationHash: reservation.operationHash,

        environment: "homologation",

        documentModel: 65,

        accessKey: buildContingencyAccessKey(

            buildAccessKey({

                cnpj: binding.issuerCnpj,

                issuedAt,

                series: 1,

                number: 10,

                numericCode: binding.numericCode
            })
        ),

        signatureVerified: true,

        schemaValidated: true,

        qrCodePresent: true,

        status: "signed_offline",

        totalCents: 2500,

        authorized: false,

        transmitted: false,

        emissionEnabled: false
    };

    return {

        binding,

        reservation,

        document
    };
}

test("Solicitacao normal permanece compativel", () => {

    assert.equal(

        normalizeContingencyRequest(undefined),

        null
    );
});

test("Contingencia exige autorizacao experimental", () => {

    assert.throws(

        () => normalizeContingencyRequest({

            ...requestFixture(),

            experimentalContingencyTest: false
        }),

        { code: "NFCE_CONTINGENCY_TEST_REQUIRED" }
    );
});

test("Contingencia nao aceita estado externo arbitrario", () => {

    assert.throws(

        () => normalizeContingencyRequest({

            ...requestFixture(),

            normalTransmissionState: "authorized"
        }),

        { code: "NFCE_CONTINGENCY_TEST_REQUIRED" }
    );
});

test("Vinculo normal nao pode mudar para contingencia", () => {

    assert.throws(

        () => assertBindingMode(

            { emissionType: 1 },

            normalizeContingencyRequest(
                requestFixture()
            )
        ),

        { code: "NFCE_PDV_EMISSION_MODE_CONFLICT" }
    );
});

test("Vinculo de contingencia nao pode voltar ao normal", () => {

    assert.throws(

        () => assertBindingMode(

            fixture().binding,

            null
        ),

        { code: "NFCE_PDV_EMISSION_MODE_CONFLICT" }
    );
});

test("Justificativa original permanece imutavel", () => {

    const { binding } = fixture();

    assert.throws(

        () => assertBindingMode(

            binding,

            {

                ...binding.contingencyContext,

                justification: "JUSTIFICATIVA ALTERADA"
            }
        ),

        { code: "NFCE_PDV_CONTINGENCY_CONTEXT_CONFLICT" }
    );
});

test("Hash da emissao normal permanece compativel", () => {

    const { binding } = fixture();

    binding.emissionType = 1;

    binding.contingencyContext = null;

    const expected = crypto

        .createHash("sha256")

        .update(JSON.stringify({

            operationId: binding.operationId,

            saleSnapshotHash: binding.saleSnapshotHash,

            issuerCnpj: binding.issuerCnpj,

            issuedAt: binding.issuedAt,

            numericCode: binding.numericCode,

            series: binding.series
        }))

        .digest("hex");

    assert.equal(

        bindingOperationHash(binding),

        expected
    );
});

test("Hash da contingencia inclui seu contexto", () => {

    const { binding } = fixture();

    const first = bindingOperationHash(binding);

    binding.contingencyContext.justification =
        "OUTRA JUSTIFICATIVA DE TESTE";

    assert.notEqual(

        bindingOperationHash(binding),

        first
    );
});

test("Vinculo sem reserva aguarda numeracao", () => {

    const { binding } = fixture();

    assert.equal(

        buildQueueSummary(binding).status,

        "pending_numbering"
    );
});

test("Numero reservado aguarda assinatura", () => {

    const { binding, reservation } = fixture();

    assert.equal(

        buildQueueSummary(

            binding,

            reservation

        ).status,

        "pending_signature"
    );
});

test("Documento assinado aguarda transmissao", () => {

    const { binding, reservation, document } =
        fixture();

    const result = buildQueueSummary(

        binding,

        reservation,

        document
    );

    assert.equal(

        result.status,

        "pending_transmission"
    );

    assert.equal(result.queued, true);

    assert.equal(result.authorized, false);

    assert.equal(result.transmitted, false);

    assert.equal(result.automaticRetry, false);
});

test("Reserva de outra unidade bloqueada", () => {

    const { binding, reservation } = fixture();

    reservation.store =
        "999999999999999999999999";

    assert.throws(

        () => buildQueueSummary(

            binding,

            reservation
        ),

        { code: "NFCE_CONTINGENCY_QUEUE_RESERVATION_INVALID" }
    );
});

test("Reserva com hash divergente bloqueada", () => {

    const { binding, reservation } = fixture();

    reservation.operationHash = "b".repeat(64);

    assert.throws(

        () => buildQueueSummary(

            binding,

            reservation
        ),

        { code: "NFCE_CONTINGENCY_QUEUE_RESERVATION_INVALID" }
    );
});

test("Documento com numeracao divergente bloqueado", () => {

    const { binding, reservation, document } =
        fixture();

    document.accessKey =
        "9".repeat(44);

    assert.throws(

        () => buildQueueSummary(

            binding,

            reservation,

            document
        ),

        { code: "NFCE_CONTINGENCY_QUEUE_DOCUMENT_INVALID" }
    );
});

test("Documento sem QR Code nao ingressa na fila", () => {

    const { binding, reservation, document } =
        fixture();

    document.qrCodePresent = false;

    assert.throws(

        () => buildQueueSummary(

            binding,

            reservation,

            document
        ),

        { code: "NFCE_CONTINGENCY_QUEUE_DOCUMENT_INVALID" }
    );
});

test("Documento sem reserva fiscal rejeitado", () => {

    const { binding, document } = fixture();

    assert.throws(

        () => buildQueueSummary(

            binding,

            null,

            document
        ),

        { code: "NFCE_CONTINGENCY_QUEUE_DOCUMENT_INVALID" }
    );
});

test("Fila nao expoe XML ou justificativa", () => {

    const { binding, reservation, document } =
        fixture();

    document.signedXml = "<XML-RESTRITO/>";

    const result = buildQueueSummary(

        binding,

        reservation,

        document
    );

    assert.equal(

        Object.hasOwn(result, "signedXml"),

        false
    );

    assert.equal(

        Object.hasOwn(result, "contingencyContext"),

        false
    );
});

// =====================================
// TESTE REAL COM MONGODB E ACBR
// =====================================

test(

    "Contingencia persistida com numeracao e assinatura reais de teste",

    {

        skip:

            process.env.NFCE_CONTINGENCY_QUEUE_DB_TEST
                !== "true",

        timeout: 120000
    },

    async t => {

        require("dotenv").config({

            quiet: true
        });

        const mongoose = require("mongoose");

        mongoose.set("autoCreate", false);

        mongoose.set("autoIndex", false);

        const {

            isFiscalApprovalConfiguration,

            isApprovalEnvironment

        } = require("../config/environment");

        assert.equal(

            isFiscalApprovalConfiguration(),

            true
        );

        const Binding =
            require("../models/fiscalPdvBindings");

        const Reservation =
            require("../models/fiscalDocumentReservations");

        const Document =
            require("../models/fiscalSignedDocuments");

        const PdvSale =
            require("../models/cash/pdvSales");

        const {

            readPdvFiscalInput

        } = require("../services/fiscal/nfcePdvSale");

        const {

            createPdvFiscalPreparation

        } = require("../services/fiscal/nfcePdvPreparation");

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

        function guard() {

            assert.equal(

                isApprovalEnvironment(

                    connection,

                    "FISCAL_CERTIFICATE_TEST_ENABLED"
                ),

                true
            );

            assert.equal(

                isApprovalEnvironment(

                    connection,

                    "PDV_TEST_ENABLED"
                ),

                true
            );
        }

        const runId =
            crypto.randomBytes(12).toString("hex");

        const names = [

            "nfce_pdv_binding_test_" + runId,

            "nfce_pdv_reservation_test_" + runId,

            "nfce_pdv_document_test_" + runId,

            "nfce_transmission_test_" + runId
        ];

        let cleanupAllowed = false;

        try {

            guard();

            for (const name of names) {

                const found =
                    await connection.db.listCollections({

                        name

                    }).toArray();

                assert.equal(found.length, 0);
            }

            cleanupAllowed = true;

            function isolatedModel(base, name, collection) {

                const schema = base.schema.clone();

                schema.set("autoCreate", false);

                schema.set("autoIndex", false);

                return connection.model(

                    name + runId,

                    schema,

                    collection
                );
            }

            const bindingModel = isolatedModel(

                Binding,

                "ContingencyBinding",

                names[0]
            );

            const reservationModel = isolatedModel(

                Reservation,

                "ContingencyReservation",

                names[1]
            );

            const documentModel = isolatedModel(

                Document,

                "ContingencyDocument",

                names[2]
            );

            const service =
                createPdvFiscalPreparation({

                    bindingModel,

                    reservationModel,

                    documentModel
                });

            const storeId =
                process.env.MP_TEST_STORE_ID;

            assert.ok(

                mongoose.isValidObjectId(storeId)
            );

            const candidates =
                await PdvSale.find({

                    store: storeId,

                    environment: "test",

                    status: "completed"

                }).select("_id")

                    .sort({ createdAt: -1 })

                    .limit(50)

                    .lean();

            let sale = null;

            for (const candidate of candidates) {

                try {

                    sale = await readPdvFiscalInput({

                        storeId,

                        saleId: String(candidate._id)
                    });

                    break;

                } catch (error) {

                    if (

                        !String(error.code || "")
                            .startsWith("NFCE_")

                    ) {

                        throw error;
                    }
                }
            }

            assert.ok(

                sale,

                "Venda fiscal compativel nao encontrada"
            );

            const input = {

                storeId,

                saleId: sale.saleId,

                contingencyRequest:
                    requestFixture()
            };

            const Attempt =
                require("../models/fiscalTransmissionAttempts");

            const attemptModel = isolatedModel(

                Attempt,

                "ContingencyAttempt",

                names[3]
            );

            // Simular interrupcao depois da reserva
            // e antes de persistir o XML assinado.

            await t.test(

                "Interrupcao preserva vinculo e reserva",

                async () => {

                    const originalCreate =
                        documentModel.create;

                    documentModel.create =
                        async function () {

                            throw Object.assign(

                                new Error("Interrupcao simulada"),

                                { code: "NFCE_TEST_ARCHIVE_INTERRUPTED" }
                            );
                        };

                    try {

                        await assert.rejects(

                            () => service.prepare(input),

                            { code: "NFCE_TEST_ARCHIVE_INTERRUPTED" }
                        );

                    } finally {

                        documentModel.create =
                            originalCreate;
                    }

                    const queued =
                        await service.getQueueSummary(input);

                    assert.equal(

                        queued.status,

                        "pending_signature"
                    );

                    assert.equal(

                        await bindingModel.countDocuments(),

                        1
                    );

                    assert.equal(

                        await reservationModel.countDocuments(),

                        1
                    );

                    assert.equal(

                        await documentModel.countDocuments(),

                        0
                    );
                }
            );

            let original;

            await t.test(

                "Reserva e documento de contingencia persistidos",

                async () => {

                    const results = await Promise.allSettled([

                        service.prepare(input),

                        service.prepare(input)
                    ]);

                    const successes = results.filter(

                        result => result.status === "fulfilled"
                    );

                    assert.ok(successes.length >= 1);

                    for (const result of results) {

                        if (result.status === "rejected") {

                            assert.equal(

                                result.reason.code,

                                "NFCE_SIGNING_BUSY"
                            );
                        }
                    }

                    original = successes[0].value;

                    for (const result of successes) {

                        assert.equal(

                            result.value.documentId,

                            original.documentId
                        );
                    }

                    assert.equal(

                        original.contingency,

                        true
                    );

                    assert.equal(

                        original.accessKey[34],

                        "9"
                    );

                    assert.equal(

                        original.totalCents,

                        sale.totalCents
                    );

                    assert.equal(

                        original.persisted,

                        true
                    );

                    assert.equal(

                        original.authorized,

                        false
                    );

                    assert.equal(

                        original.transmitted,

                        false
                    );

                    assert.equal(

                        original.status,

                        "pending_transmission"
                    );
                }
            );

            assert.ok(original);

            await t.test(

                "Repeticao recupera exatamente o mesmo documento",

                async () => {

                    const repeated =
                        await service.prepare(input);

                    assert.equal(

                        repeated.documentId,

                        original.documentId
                    );

                    assert.equal(

                        repeated.reservationId,

                        original.reservationId
                    );

                    assert.equal(

                        repeated.accessKey,

                        original.accessKey
                    );

                    assert.equal(

                        repeated.replayed,

                        true
                    );
                }
            );

            await t.test(

                "Venda em contingencia nao gera segunda NFC-e normal",

                async () => {

                    await assert.rejects(

                        () => service.prepare({

                            storeId,

                            saleId: sale.saleId
                        }),

                        { code: "NFCE_PDV_EMISSION_MODE_CONFLICT" }
                    );
                }
            );

            await t.test(

                "Nova justificativa nao altera vinculo existente",

                async () => {

                    await assert.rejects(

                        () => service.prepare({

                            ...input,

                            contingencyRequest: {

                                ...input.contingencyRequest,

                                justification:
                                    "OUTRA JUSTIFICATIVA DE CONTINGENCIA"
                            }
                        }),

                        { code: "NFCE_PDV_CONTINGENCY_CONTEXT_CONFLICT" }
                    );
                }
            );

            await t.test(

                "Fila recupera documento persistido",

                async () => {

                    const queued =
                        await service.getQueueSummary(input);

                    assert.equal(

                        queued.documentId,

                        original.documentId
                    );

                    assert.equal(

                        queued.status,

                        "pending_transmission"
                    );

                    assert.equal(

                        queued.authorized,

                        false
                    );

                    assert.equal(

                        queued.emissionEnabled,

                        false
                    );

                    assert.equal(

                        Object.hasOwn(queued, "signedXml"),

                        false
                    );
                }
            );

            await t.test(

                "Outra unidade nao recupera documento",

                async () => {

                    const result =
                        await service.getQueueSummary({

                            ...input,

                            storeId:

                                new mongoose.Types.ObjectId()
                                    .toString()
                        });

                    assert.equal(result, null);
                }
            );

            await t.test(

                "Somente um vinculo, reserva e documento existem",

                async () => {

                    for (const model of [

                        bindingModel,

                        reservationModel,

                        documentModel

                    ]) {

                        assert.equal(

                            await model.countDocuments(),

                            1
                        );
                    }
                }
            );

            function recovery(scenario) {

                return createExperimentalContingencyRecovery({

                    bindingModel,

                    reservationModel,

                    documentModel,

                    attemptModel,

                    scenario
                });
            }

            const recoveryService = recovery({

                sendResult: "timeout",

                consultResult: "authorized"
            });

            await t.test(

                "Timeout gera tentativa persistida",

                async () => {

                    const result = await recoveryService

                        .simulateTransmission(input);

                    assert.equal(

                        result.transmissionStatus,

                        "unknown"
                    );

                    assert.equal(

                        result.reconciliationRequired,

                        true
                    );

                    assert.equal(result.authorized, false);

                    assert.equal(result.automaticRetry, false);
                }
            );

            await t.test(

                "Tentativa repetida nao gera novo envio",

                async () => {

                    const first =
                        await recoveryService.getSummary(input);

                    const repeated = await recoveryService

                        .simulateTransmission(input);

                    assert.equal(

                        repeated.attemptId,

                        first.attemptId
                    );

                    assert.equal(

                        await attemptModel.countDocuments(),

                        1
                    );
                }
            );

            await t.test(

                "Consulta sem resultado nao libera reenvio",

                async () => {

                    const result = await recovery({

                        consultResult: "not_found"

                    }).reconcileSimulation(input);

                    assert.equal(

                        result.reconciliationRequired,

                        true
                    );

                    assert.equal(result.automaticRetry, false);

                    assert.equal(result.authorized, false);
                }
            );

            await t.test(

                "Digest divergente nao confirma autorizacao",

                async () => {

                    const result = await recovery({

                        consultResult: "wrong_digest"

                    }).reconcileSimulation(input);

                    assert.equal(

                        result.simulatedAuthorization,

                        false
                    );

                    assert.equal(

                        result.reconciliationRequired,

                        true
                    );
                }
            );

            await t.test(

                "Protocolo valido recupera documento sem reenviar",

                async () => {

                    const result = await recoveryService

                        .reconcileSimulation(input);

                    assert.equal(

                        result.status,

                        "simulated_authorized"
                    );

                    assert.equal(

                        result.simulatedAuthorization,

                        true
                    );

                    assert.equal(

                        result.reconciliationRequired,

                        false
                    );

                    assert.equal(result.authorized, false);

                    assert.equal(result.transmitted, false);

                    assert.equal(result.emissionEnabled, false);

                    assert.equal(result.documentId, original.documentId);
                }
            );

            await t.test(

                "Reconciliacao repetida preserva protocolo",

                async () => {

                    const first = await recoveryService

                        .getSummary(input);

                    const result = await recoveryService

                        .reconcileSimulation(input);

                    assert.equal(result.protocol, first.protocol);

                    assert.equal(result.attemptId, first.attemptId);

                    assert.equal(

                        await attemptModel.countDocuments(),

                        1
                    );

                    assert.equal(

                        Object.hasOwn(result, "protocolXml"),

                        false
                    );

                    assert.equal(

                        Object.hasOwn(result, "signedXml"),

                        false
                    );
                }
            );

            await t.test(

                "Transmissao convencional nao recupera contingencia",

                async () => {

                    const {
                        createTransmissionService
                    } = require("../services/fiscal/nfceTransmission");

                    const normal = createTransmissionService({

                        attemptModel,

                        documentModel,

                        simulation: true,

                        transport: {

                            async send() {

                                assert.fail("Envio indevido");
                            }
                        }
                    });

                    await assert.rejects(

                        () => normal.transmit({

                            storeId,

                            documentId: original.documentId
                        }),

                        { code: "NFCE_TRANSMISSION_DOCUMENT_INVALID" }
                    );
                }
            );

            await t.test(

                "Outra unidade nao consulta recuperacao",

                async () => {

                    const result = await recoveryService

                        .getSummary({

                            ...input,

                            storeId:

                                new mongoose.Types.ObjectId()
                                    .toString()
                        });

                    assert.equal(result, null);
                }
            );

            await t.test(

                "Contingencia nao permite transporte externo",

                async () => {

                    const {
                        createTransmissionService
                    } = require("../services/fiscal/nfceTransmission");

                    assert.throws(

                        () => createTransmissionService({

                            attemptModel,

                            documentModel,

                            simulation: true,

                            experimentalContingencyTest: true,

                            transport: {}
                        }),

                        { code: "NFCE_CONTINGENCY_SIMULATION_REQUIRED" }
                    );
                }
            );

            await t.test(

                "Venda original permanece inalterada",

                async () => {

                    const current =
                        await readPdvFiscalInput({

                            storeId,

                            saleId: sale.saleId
                        });

                    assert.equal(

                        current.saleSnapshotHash,

                        sale.saleSnapshotHash
                    );
                }
            );

        } finally {

            try {

                if (cleanupAllowed) {

                    guard();

                    for (const name of names) {

                        assert.match(

                            name,

                            /^nfce_(?:pdv_(?:binding|reservation|document)|transmission)_test_[a-f0-9]{24}$/
                        );

                        const found =
                            await connection.db.listCollections({

                                name

                            }).toArray();

                        if (found.length === 1) {

                            await connection.db

                                .collection(name)

                                .drop();
                        }
                    }

                    console.log(

                        "[OK] Colecoes temporarias removidas"
                    );
                }

            } finally {

                await mongoose.disconnect();
            }
        }
    }
);


const {

    classifyOperationalAlert,

    createExperimentalContingencyRecovery

} = require("../services/fiscal/nfceContingencyRecovery");

test("Contingencia recente possui alerta normal", () => {

    const issuedAt =
        "2026-12-13T10:00:00-03:00";

    const result = classifyOperationalAlert(

        issuedAt,

        Date.parse(issuedAt) + 3600000
    );

    assert.equal(result.level, "normal");

    assert.equal(result.elapsedMinutes, 60);
});

test("Vinte horas geram alerta operacional", () => {

    const issuedAt =
        "2026-12-13T10:00:00-03:00";

    const result = classifyOperationalAlert(

        issuedAt,

        Date.parse(issuedAt) + 72000000
    );

    assert.equal(result.level, "warning");
});

test("Vinte e quatro horas geram alerta critico", () => {

    const issuedAt =
        "2026-12-13T10:00:00-03:00";

    const result = classifyOperationalAlert(

        issuedAt,

        Date.parse(issuedAt) + 86400000
    );

    assert.equal(result.level, "critical");

    assert.equal(result.operationalOnly, true);

    assert.equal(result.legalDeadlineVerified, false);
});

test("Data futura nao gera alerta fiscal incorreto", () => {

    const issuedAt =
        "2026-12-13T10:00:00-03:00";

    assert.throws(

        () => classifyOperationalAlert(

            issuedAt,

            Date.parse(issuedAt) - 1000
        ),

        { code: "NFCE_CONTINGENCY_ALERT_DATE_INVALID" }
    );
});

test("Data invalida rejeitada", () => {

    assert.throws(

        () => classifyOperationalAlert("INVALIDO"),

        { code: "NFCE_CONTINGENCY_ALERT_DATE_INVALID" }
    );
});

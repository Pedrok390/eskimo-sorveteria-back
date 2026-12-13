"use strict";

const {

    isApprovalEnvironment

} = require("../../config/environment");

const {

    hashXml,

    verifySignedXml

} = require("./nfceXmlIntegrity");

const {

    readSignedDigest,

    parseAcbrResponse

} = require("./nfceTransmissionResponse");

const {

    verificationRead

} = require("./verificationRead");

function fail(code) {

    throw Object.assign(
        new Error(code),
        { code }
    );
}

// =====================================
// CONFERIR CREDENCIAMENTO
// =====================================

function validateTransmissionReadiness(status) {

    if (
        status?.environment !== "homologation" ||
        status.documentModel !== 65
    ) {

        fail("NFCE_TRANSMISSION_ENVIRONMENT_INVALID");
    }

    for (const [kind, expected] of [

        ["automatic", "passed"],

        ["registration_cisc", "confirmed"],

        ["credential_homologation_ccc", "confirmed"]

    ]) {

        const check = status.checks?.[kind];

        if (
            check?.status !== expected ||
            check.matchesCurrentSnapshot !== true ||
            check.validity?.current !== true
        ) {

            fail("NFCE_TRANSMISSION_CREDENTIAL_REQUIRED");
        }
    }

    return true;
}

// =====================================
// SERVICO DE TRANSMISSAO
// =====================================

function createTransmissionService({

    attemptModel,

    documentModel,

    transport,

    simulation = false,

    experimentalContingencyTest = false,

    contingencyScenario

}) {

    if (experimentalContingencyTest === true) {

        if (simulation !== true || transport !== undefined) {

            fail("NFCE_CONTINGENCY_SIMULATION_REQUIRED");
        }

        transport = require("./nfceContingencySimulator")
            .createContingencySimulator(contingencyScenario);
    }

    function guard() {

        if (
            attemptModel.db !== documentModel.db ||
            !isApprovalEnvironment(

                attemptModel.db,

                "FISCAL_CERTIFICATE_TEST_ENABLED"
            )
        ) {

            fail("FISCAL_APPROVAL_ENVIRONMENT_REQUIRED");
        }

        if (experimentalContingencyTest === true) {

            const match = documentModel.collection.name.match(

                /^nfce_pdv_document_test_([a-f0-9]{24})$/

            );

            if (

                simulation !== true ||

                !match ||

                attemptModel.collection.name !==
                    "nfce_transmission_test_" + match[1]

            ) {

                fail("NFCE_CONTINGENCY_SIMULATION_COLLECTION_INVALID");
            }
        }

        // Simulacao nunca utiliza a colecao
        // definitiva de tentativas fiscais.

        if (
            simulation &&
            !/^nfce_transmission_test_[a-f0-9]{24}$/
                .test(attemptModel.collection.name)
        ) {

            fail("NFCE_TRANSMISSION_SIMULATION_COLLECTION_INVALID");
        }

        // Bloqueio intencional ate a integracao
        // nativa e o credenciamento serem concluidos.

        if (!simulation) {

            fail("NFCE_REAL_TRANSMISSION_DISABLED");
        }
    }

    async function ensureIndexes() {

        guard();

        await attemptModel.createIndexes();

        const indexes =
            await attemptModel.collection.indexes();

        for (const expected of [

            {

                name: "fiscal_transmission_document_unique",

                key: { documentId: 1 }
            },

            {

                name: "fiscal_transmission_key_unique",

                key: {

                    environment: 1,

                    accessKey: 1
                }
            }

        ]) {

            const actual = indexes.find(index =>

                index.name === expected.name
            );

            if (
                !actual ||
                actual.unique !== true ||
                actual.sparse === true ||
                actual.partialFilterExpression ||
                JSON.stringify(actual.key) !==
                    JSON.stringify(expected.key)
            ) {

                fail("NFCE_TRANSMISSION_INDEX_INVALID");
            }
        }
    }

    function serialize(record) {

        return {

            attemptId: String(record._id),

            documentId: String(record.documentId),

            accessKey: record.accessKey,

            status: record.status,

            cStat: record.cStat,

            protocol: record.protocol,

            reason: record.reason,

            simulation: record.simulation,

            authorized:

                record.simulation === false &&
                record.status === "authorized",

            simulatedAuthorization:

                record.simulation === true &&
                record.status === "authorized",

            automaticRetry: false,

            emissionEnabled: false
        };
    }

    async function readExpected(storeId, documentId) {

        const document =
            await documentModel.findOne({

                _id: documentId,

                store: storeId
            }).select("+signedXml").lean();

        if (
            !document ||
            document.status !== "signed_offline" ||

            document.accessKey?.[34] !==

                (experimentalContingencyTest === true ? "9" : "1") ||
            document.environment !== "homologation" ||
            document.documentModel !== 65 ||
            document.signatureVerified !== true ||
            document.schemaValidated !== true ||
            document.qrCodePresent !== true ||
            document.authorized !== false ||
            document.transmitted !== false ||
            document.emissionEnabled !== false ||
            hashXml(document.signedXml) !==
                document.xmlHash
        ) {

            fail("NFCE_TRANSMISSION_DOCUMENT_INVALID");
        }

        const integrity = verifySignedXml({

            ...document,

            signed: true,

            xmlBytes: Buffer.byteLength(
                document.signedXml,
                "utf8"
            )
        });

        if (
            integrity.signatureVerified !== true ||
            integrity.qrCodePresent !== true
        ) {

            fail("NFCE_TRANSMISSION_INTEGRITY_FAILED");
        }

        const expected = {

            accessKey: document.accessKey,

            digest: readSignedDigest(

                document.signedXml,

                document.accessKey
            )
        };

        guard();

        return { document, expected };
    }

    async function transmit({

        storeId,

        documentId

    }) {

        guard();

        if (
            !/^[a-f0-9]{24}$/.test(storeId || "") ||
            !/^[a-f0-9]{24}$/.test(documentId || "")
        ) {

            fail("NFCE_TRANSMISSION_ID_INVALID");
        }

        if (
            !transport ||
            typeof transport.send !== "function"
        ) {

            fail("NFCE_TRANSPORT_INVALID");
        }

        await ensureIndexes();

        guard();

        const { document, expected } =
            await readExpected(storeId, documentId);

        const existing =
            await attemptModel.findOne({

                store: storeId,

                documentId

            }).lean();

        if (existing) {

            if (

                existing.accessKey !== document.accessKey ||

                existing.xmlHash !== document.xmlHash ||

                existing.simulation !== simulation ||

                existing.environment !== "homologation"

            ) {

                fail("NFCE_TRANSMISSION_DOCUMENT_CONFLICT");
            }

            return serialize(existing);
        }

        guard();

        // Registrar ANTES de chamar o transporte.

        let attempt;

        try {

            attempt = await attemptModel.create({

                store: storeId,

                documentId,

                accessKey: document.accessKey,

                xmlHash: document.xmlHash,

                environment: "homologation",

                status: "awaiting_result",

                simulation
            });

        } catch (error) {

            if (error.code !== 11000) {

                throw error;
            }

            const recovered =
                await attemptModel.findOne({

                    store: storeId,

                    documentId
                }).lean();

            if (!recovered) {

                fail("NFCE_TRANSMISSION_CONFLICT");
            }

            return serialize(recovered);
        }

        // Somente a instancia que criou a
        // tentativa pode chamar o transporte.

        let result;

        try {

            guard();

            const response = await transport.send({

                accessKey: expected.accessKey,

                digest: expected.digest,

                environment: "homologation"

                // Nesta etapa, o transporte e simulado.
                // Nenhum XML e enviado a SEFAZ.
            });

            result = parseAcbrResponse(

                response,

                expected
            );

        } catch {

            result = {

                status: "unknown",

                reason: "TRANSPORT_FAILURE"
            };
        }

        const changes = {

            status: result.status,

            cStat: result.cStat ?? null,

            protocol: result.protocol || "",

            protocolXml: result.protocolXml || "",

            receivedAt: result.receivedAt || "",

            reason: result.reason || ""
        };

        guard();

        // Validar o documento completo antes
        // da alteracao condicional de estado.

        attempt.set(changes);

        await attempt.validate();

        const updated =
            await attemptModel.findOneAndUpdate(

                {

                    _id: attempt._id,

                    store: storeId,

                    status: "awaiting_result"
                },

                {

                    $set: changes
                },

                {

                    returnDocument: "after",

                    runValidators: true
                }

            ).lean();

        if (!updated) {

            fail("NFCE_TRANSMISSION_STATE_CONFLICT");
        }

        return serialize(updated);
    }

    // =====================================
    // RECUPERAR PROTOCOLO SEM REENVIAR
    // =====================================

    async function reconcile({

        storeId,

        documentId

    }) {

        guard();

        if (

            !/^[a-f0-9]{24}$/.test(storeId || "") ||

            !/^[a-f0-9]{24}$/.test(documentId || "")

        ) {

            fail("NFCE_TRANSMISSION_ID_INVALID");
        }

        const attempt = await attemptModel.findOne({

            store: storeId,

            documentId

        }).select("+protocolXml");

        guard();

        if (

            !attempt ||

            attempt.simulation !== simulation ||

            attempt.environment !== "homologation"

        ) {

            fail("NFCE_TRANSMISSION_ATTEMPT_INVALID");
        }

        const { document, expected } =
            await readExpected(storeId, documentId);

        if (

            attempt.accessKey !== expected.accessKey ||

            attempt.xmlHash !== document.xmlHash

        ) {

            fail("NFCE_TRANSMISSION_DOCUMENT_CONFLICT");
        }

        if (attempt.status === "authorized") {

            return serialize(attempt);
        }

        if (

            ![
                "awaiting_result",
                "unknown",
                "review_required"
            ].includes(attempt.status)

        ) {

            fail("NFCE_TRANSMISSION_STATE_INVALID");
        }

        // Nao interferir em um envio recente.
        // Consultar tentativas interrompidas
        // somente apos o prazo de seguranca.

        if (

            attempt.status === "awaiting_result" &&

            (
                !Number.isFinite(
                    new Date(attempt.updatedAt).getTime()
                ) ||

                Date.now() -
                    new Date(attempt.updatedAt).getTime()
                    < 120000
            )

        ) {

            fail("NFCE_TRANSMISSION_STILL_PROCESSING");
        }

        if (

            !transport ||

            typeof transport.consult !== "function"

        ) {

            fail("NFCE_CONSULT_TRANSPORT_INVALID");
        }

        const previousStatus = attempt.status;

        let result;

        try {

            guard();

            const response = await transport.consult({

                accessKey: expected.accessKey,

                digest: expected.digest,

                environment: "homologation"
            });

            result = parseAcbrResponse(
                response,
                expected
            );

        } catch {

            result = {

                status: "unknown",

                reason: "CONSULTATION_FAILURE"
            };
        }

        guard();

        // Consulta sem protocolo valido nunca
        // permite uma nova tentativa de envio.

        if (result.status !== "authorized") {

            const current =
                await attemptModel.findById(
                    attempt._id
                ).lean();

            if (!current) {

                fail("NFCE_TRANSMISSION_STATE_CONFLICT");
            }

            guard();

            return {

                ...serialize(current),

                consultationStatus: result.status,

                consultationCStat: result.cStat ?? null
            };
        }

        const changes = {

            status: "authorized",

            cStat: result.cStat,

            protocol: result.protocol,

            protocolXml: result.protocolXml,

            receivedAt: result.receivedAt,

            reason: ""
        };

        attempt.set(changes);

        await attempt.validate();

        guard();

        const updated =
            await attemptModel.findOneAndUpdate(

                {

                    _id: attempt._id,

                    store: storeId,

                    xmlHash: document.xmlHash,

                    status: previousStatus

                },

                { $set: changes },

                {

                    returnDocument: "after",

                    runValidators: true
                }

            ).lean();

        if (updated) {

            return serialize(updated);
        }

        // Outra consulta pode ter recuperado
        // o protocolo simultaneamente.

        const recovered =
            await attemptModel.findById(
                attempt._id
            ).lean();

        if (

            !recovered ||

            recovered.status !== "authorized" ||

            recovered.protocol !== result.protocol

        ) {

            fail("NFCE_TRANSMISSION_STATE_CONFLICT");
        }

        return serialize(recovered);
    }

    async function getReadiness(storeId) {

        const status =
            await verificationRead.getStatus(storeId);

        return validateTransmissionReadiness(status);
    }

    return Object.freeze({

        transmit,

        reconcile,

        getReadiness
    });
}

module.exports = {

    validateTransmissionReadiness,

    createTransmissionService
};

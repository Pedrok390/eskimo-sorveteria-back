
"use strict";

const crypto = require("node:crypto");

const {
    isApprovalEnvironment
} = require("../../config/environment");

const {
    fiscalCancellationAttemptSchema
} = require("../../models/fiscalCancellationAttempts");

const {
    prepareExperimentalCancellation,

    interpretExperimentalCancellation
} = require("./nfceCancellation");

function fail(code) {

    throw Object.assign(
        new Error(code),
        { code }
    );
}

function id(value) {

    const result =
        String(value ?? "");

    if (!/^[a-f0-9]{24}$/i.test(result)) {

        fail("NFCE_CANCEL_LEDGER_ID_INVALID");
    }

    return result.toLowerCase();
}

function hash(value) {

    return crypto

        .createHash("sha256")

        .update(value, "utf8")

        .digest("hex");
}

const {
    fiscalCancellationRecoverySchema
} = require("../../models/fiscalCancellationRecoveries");

const {
    reconcileExperimentalCancellation
} = require("./nfceCancellationRecovery");

function createExperimentalCancellationLedger({

    connection,

    runId

}) {

    runId = id(runId);

    function guard() {

        if (
            !isApprovalEnvironment(

                connection,

                "FISCAL_CERTIFICATE_TEST_ENABLED"
            )
        ) {

            fail("FISCAL_APPROVAL_ENVIRONMENT_REQUIRED");
        }
    }

    guard();

    const collectionName =
        "nfce_cancellation_test_" + runId;

    const modelName =
        "FiscalCancellationTest_" + runId;

    const model =
        connection.models[modelName] ||

        connection.model(

            modelName,

            fiscalCancellationAttemptSchema,

            collectionName
        );

    if (
        model.db !== connection ||

        model.collection.name !== collectionName
    ) {

        fail("NFCE_CANCEL_LEDGER_COLLECTION_INVALID");
    }

    // =====================================
    // GARANTIR INDICES UNICOS
    // =====================================

    async function ensureIndexes() {

        guard();

        await model.createIndexes();

        guard();

        const indexes =
            await model.collection.indexes();

        for (const expected of [

            {
                name:
                    "fiscal_cancellation_document_unique",

                key: {
                    documentId: 1
                }
            },

            {
                name:
                    "fiscal_cancellation_key_unique",

                key: {

                    environment: 1,

                    accessKey: 1
                }
            }

        ]) {

            const actual = indexes.find(

                index => index.name === expected.name
            );

            if (
                !actual ||

                actual.unique !== true ||

                actual.sparse === true ||

                actual.partialFilterExpression ||

                JSON.stringify(actual.key) !==
                    JSON.stringify(expected.key)
            ) {

                fail("NFCE_CANCEL_LEDGER_INDEX_INVALID");
            }
        }
    }

    // =====================================
    // RESPOSTA RESTRITA
    // =====================================

    function serialize(record) {

        return {

            cancellationId: String(record._id),

            documentId: String(record.documentId),

            storeId: String(record.store),

            actorId: String(record.actorId),

            accessKey: record.accessKey,

            eventId: record.eventId,

            requestHash: record.requestHash,

            status: record.status,

            cStat: record.cStat,

            protocol: record.protocol,

            requestedAt: record.requestedAt,

            registeredAt: record.registeredAt,

            reason: record.reason,

            simulation: true,

            simulatedCancellation:
                record.simulatedCancellation === true,

            cancelled: false,

            transmitted: false,

            automaticRetry: false,

            emissionEnabled: false
        };
    }

    // =====================================
    // REGISTRAR SIMULACAO
    // =====================================

    async function recordSimulation(input) {

        guard();

        if (
            typeof input?.responseXml !== "string" ||

            Buffer.byteLength(
                input.responseXml,
                "utf8"
            ) > 524288
        ) {

            fail("NFCE_CANCEL_LEDGER_RESPONSE_INVALID");
        }

        // Nenhuma resposta externa e consultada.
        // A solicitacao e reconstruida pelo motor.

        const request =
            prepareExperimentalCancellation(input);

        const responseXml =
            input.responseXml;

        const result =
            interpretExperimentalCancellation({

                request,

                responseXml,

                experimentalCancellationTest: true
            });

        await ensureIndexes();

        guard();

        const data = {

            store: request.storeId,

            documentId: request.documentId,

            actorId: request.actorId,

            environment: "homologation",

            simulation: true,

            accessKey: request.accessKey,

            eventId: request.eventId,

            requestHash: request.requestHash,

            documentXmlHash:
                request.documentXmlHash,

            authorizationProtocol:
                request.authorizationProtocol,

            justification: request.justification,

            requestedAt: request.requestedAt,

            merchandiseCirculated: false,

            requestSnapshot:
                structuredClone(request),

            requestXml: request.xml,

            requestXmlHash: request.xmlHash,

            responseXml,

            responseHash: hash(responseXml),

            status: result.status,

            cStat: result.cStat ?? null,

            protocol: result.protocol || "",

            registeredAt: result.registeredAt || "",

            reason: result.reason || "",

            simulatedCancellation:
                result.simulatedCancellation,

            cancelled: false,

            transmitted: false,

            automaticRetry: false,

            emissionEnabled: false
        };

        try {

            guard();

            const record =
                await model.create(data);

            return serialize(record);

        } catch (error) {

            if (error.code !== 11000) {

                throw error;
            }

            guard();

            const existing =
                await model.findOne({

                    store: request.storeId,

                    documentId: request.documentId

                }).lean();

            if (
                !existing ||

                existing.requestHash !==
                    request.requestHash ||

                existing.accessKey !==
                    request.accessKey
            ) {

                fail("NFCE_CANCEL_LEDGER_CONFLICT");
            }

            // Uma repeticao nunca substitui
            // a resposta anteriormente registrada.

            return serialize(existing);
        }
    }

    // =====================================
    // CONSULTAR REGISTRO EXPERIMENTAL
    // =====================================

    async function getSummary({

        storeId,

        documentId,

        actor

    }) {

        guard();

        storeId = id(storeId);

        documentId = id(documentId);

        if (
            actor?.role !== "owner" ||

            id(actor.storeId) !== storeId
        ) {

            fail("NFCE_CANCEL_PERMISSION_DENIED");
        }

        id(actor.userId);

        const record =
            await model.findOne({

                store: storeId,

                documentId

            }).lean();

        return record

            ? serialize(record)

            : null;
    }

    // =====================================
    // RECUPERACAO EXPERIMENTAL
    // =====================================

    function recoveryModel() {

        guard();

        const name =
            "FiscalCancellationRecoveryTest_" + runId;

        const collection =
            "nfce_cancellation_recovery_test_" + runId;

        const recovery =
            connection.models[name] ||

            connection.model(

                name,

                fiscalCancellationRecoverySchema,

                collection
            );

        if (

            recovery.db !== connection ||

            recovery.collection.name !== collection
        ) {

            fail("NFCE_CANCEL_RECOVERY_COLLECTION_INVALID");
        }

        return recovery;
    }

    function authorizeRecovery(storeId, actor) {

        if (

            actor?.role !== "owner" ||

            id(actor.storeId) !== storeId
        ) {

            fail("NFCE_CANCEL_PERMISSION_DENIED");
        }

        return id(actor.userId);
    }

    function serializeRecovery(record) {

        return {

            recoveryId: String(record._id),

            cancellationId:
                String(record.cancellationId),

            documentId: String(record.documentId),

            storeId: String(record.store),

            actorId: String(record.actorId),

            requestHash: record.requestHash,

            accessKey: record.accessKey,

            protocol: record.protocol,

            registeredAt: record.registeredAt,

            previousStatus: record.previousStatus,

            status: "simulated_cancelled",

            reconciliationStatus: "simulated_recovered",

            simulation: true,

            simulatedCancellation: true,

            recovered: true,

            cancelled: false,

            transmitted: false,

            automaticRetry: false,

            emissionEnabled: false
        };
    }

    async function reconcileSimulation({

        storeId,

        documentId,

        actor,

        recoveredXml

    }) {

        guard();

        storeId = id(storeId);

        documentId = id(documentId);

        const actorId =
            authorizeRecovery(storeId, actor);

        if (

            typeof recoveredXml !== "string" ||

            Buffer.byteLength(
                recoveredXml,
                "utf8"
            ) > 524288

        ) {

            fail("NFCE_CANCEL_LEDGER_RESPONSE_INVALID");
        }

        const original =
            await model.findOne({

                store: storeId,

                documentId

            })
                .select(
                    "+requestSnapshot +requestXml " +
                    "+responseXml"
                )
                .lean();

        if (!original) {

            fail("NFCE_CANCEL_RECOVERY_ORIGINAL_REQUIRED");
        }

        if (

            original.simulation !== true ||

            original.environment !== "homologation" ||

            original.cancelled !== false ||

            original.transmitted !== false ||

            original.emissionEnabled !== false ||

            !["unknown", "review_required"]
                .includes(original.status)

        ) {

            fail("NFCE_CANCEL_RECOVERY_STATE_INVALID");
        }

        const request =
            original.requestSnapshot;

        if (

            !request ||

            request.requestHash !==
                original.requestHash ||

            request.storeId !== storeId ||

            request.documentId !== documentId ||

            request.accessKey !== original.accessKey ||

            request.eventId !== original.eventId ||

            request.actorId !== String(original.actorId) ||

            request.xml !== original.requestXml ||

            hash(original.requestXml) !==
                original.requestXmlHash ||

            hash(original.responseXml) !==
                original.responseHash ||

            request.documentXmlHash !==
                original.documentXmlHash ||

            request.authorizationProtocol !==
                original.authorizationProtocol

        ) {

            fail("NFCE_CANCEL_RECOVERY_ORIGINAL_INTEGRITY");
        }

        // Reconstruir o resultado original a partir
        // das evidencias armazenadas no banco.

        const previous =
            interpretExperimentalCancellation({

                request,

                responseXml:
                    original.responseXml,

                experimentalCancellationTest: true
            });

        if (

            previous.status !== original.status ||

            (previous.cStat ?? null) !==
                original.cStat

        ) {

            fail("NFCE_CANCEL_RECOVERY_ORIGINAL_INTEGRITY");
        }

        const result =
            reconcileExperimentalCancellation({

                request,

                previous,

                recoveredXml,

                experimentalCancellationTest: true
            });

        if (result.recovered !== true) {

            return {

                ...serialize(original),

                recovered: false,

                reconciliationStatus: "unresolved"
            };
        }

        guard();

        const recovery = recoveryModel();

        await recovery.createIndexes();

        guard();

        const indexes =
            await recovery.collection.indexes();

        const index = indexes.find(item =>

            item.name ===
                "fiscal_cancellation_recovery_unique"
        );

        if (

            !index ||

            index.unique !== true ||

            index.sparse === true ||

            index.partialFilterExpression ||

            JSON.stringify(index.key) !==
                JSON.stringify({ cancellationId: 1 })

        ) {

            fail("NFCE_CANCEL_RECOVERY_INDEX_INVALID");
        }

        const data = {

            store: storeId,

            documentId,

            cancellationId: original._id,

            actorId,

            requestHash: original.requestHash,

            originalResponseHash:
                original.responseHash,

            recoveredXmlHash:
                hash(recoveredXml),

            accessKey: original.accessKey,

            protocol: result.protocol,

            registeredAt: result.registeredAt,

            previousStatus: original.status,

            recoveredXml,

            environment: "homologation",

            simulation: true,

            cancelled: false,

            transmitted: false
        };

        try {

            guard();

            const record =
                await recovery.create(data);

            return serializeRecovery(record);

        } catch (error) {

            if (error.code !== 11000) {

                throw error;
            }

            guard();

            const existing =
                await recovery.findOne({

                    store: storeId,

                    cancellationId: original._id

                }).lean();

            if (

                !existing ||

                existing.requestHash !==
                    data.requestHash ||

                existing.protocol !==
                    data.protocol ||

                existing.recoveredXmlHash !==
                    data.recoveredXmlHash ||

                existing.originalResponseHash !==
                    data.originalResponseHash

            ) {

                fail("NFCE_CANCEL_RECOVERY_CONFLICT");
            }

            return serializeRecovery(existing);
        }
    }

    async function getRecoverySummary({

        storeId,

        documentId,

        actor

    }) {

        guard();

        storeId = id(storeId);

        documentId = id(documentId);

        authorizeRecovery(storeId, actor);

        const recovery = recoveryModel();

        const record =
            await recovery.findOne({

                store: storeId,

                documentId

            }).lean();

        return record

            ? serializeRecovery(record)

            : null;
    }

    return {

        ensureIndexes,

        recordSimulation,

        getSummary,

        reconcileSimulation,

        getRecoverySummary
    };
}

module.exports = {

    createExperimentalCancellationLedger

};

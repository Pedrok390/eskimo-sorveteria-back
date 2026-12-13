
"use strict";

const crypto = require("node:crypto");

const Reservation =
    require("../../models/fiscalDocumentReservations");

const {
    fiscalInvalidationAttemptSchema
} = require("../../models/fiscalInvalidationAttempts");

const {
    isApprovalEnvironment
} = require("../../config/environment");

const {

    validateNumberingIndexes,

    createMongoNumberingService

} = require("./nfceNumberingRepository");

const {

    prepareExperimentalInvalidation,

    interpretExperimentalInvalidation

} = require("./nfceInvalidation");

function fail(code) {

    throw Object.assign(
        new Error(code),
        { code }
    );
}

function hash(value) {

    return crypto
        .createHash("sha256")
        .update(value, "utf8")
        .digest("hex");
}

function authorize(storeId, actor) {

    if (

        typeof storeId !== "string" ||

        !/^[a-f0-9]{24}$/.test(storeId) ||

        actor?.role !== "owner" ||

        actor.storeId !== storeId ||

        !/^[a-f0-9]{24}$/.test(actor.userId || "")

    ) {

        fail("NFCE_INVALIDATION_PERMISSION_DENIED");
    }
}

// =====================================
// SCHEMA EXPERIMENTAL CORRIGIDO
// =====================================

function createExperimentalReservationSchema() {

    const schema =
        Reservation.schema.clone();

    schema.set("autoCreate", false);

    schema.set("autoIndex", false);

    // Remover o campo e seus validadores clonados.

    schema.remove("status");

    // Criar um novo SchemaType independente.

    schema.add({

        status: {

            type: String,

            enum: [

                "reserved",

                "invalidation_hold"
            ],

            default: "reserved",

            required: true,

            immutable: true
        }
    });

    return schema;
}

// =====================================
// LEDGER ISOLADO
// =====================================

function createExperimentalInvalidationLedger({

    connection,

    runId

}) {

    function guard() {

        if (

            !/^[a-f0-9]{24}$/.test(runId || "") ||

            !isApprovalEnvironment(

                connection,

                "FISCAL_CERTIFICATE_TEST_ENABLED"
            )

        ) {

            fail("NFCE_INVALIDATION_ENVIRONMENT_REQUIRED");
        }
    }

    guard();

    const reservationName =
        "InvalidationReservationTest_" + runId;

    const attemptName =
        "InvalidationAttemptTest_" + runId;

    const reservationCollection =
        "nfce_invalidation_reservation_test_" + runId;

    const attemptCollection =
        "nfce_invalidation_attempt_test_" + runId;

    const reservationModel =

        connection.models[reservationName] ||

        connection.model(

            reservationName,

            createExperimentalReservationSchema(),

            reservationCollection
        );

    const attemptModel =

        connection.models[attemptName] ||

        connection.model(

            attemptName,

            fiscalInvalidationAttemptSchema.clone(),

            attemptCollection
        );

    function guardModels() {

        guard();

        if (

            reservationModel.db !== connection ||

            attemptModel.db !== connection ||

            reservationModel.collection.name !==
                reservationCollection ||

            attemptModel.collection.name !==
                attemptCollection

        ) {

            fail("NFCE_INVALIDATION_COLLECTION_INVALID");
        }
    }

    let indexPromise = null;

    async function ensureIndexes() {

        guardModels();

        if (!indexPromise) {

            indexPromise = (async () => {

                await reservationModel.createIndexes();

                await attemptModel.createIndexes();

            })().finally(() => {

                indexPromise = null;
            });
        }

        await indexPromise;

        guardModels();

        validateNumberingIndexes(

            await reservationModel.collection.indexes()
        );

        const indexes =
            await attemptModel.collection.indexes();

        const index = indexes.find(item =>

            item.name ===
                "fiscal_invalidation_request_unique"
        );

        if (

            !index ||

            index.unique !== true ||

            index.sparse === true ||

            index.partialFilterExpression ||

            JSON.stringify(index.key) !==

                JSON.stringify({

                    environment: 1,

                    requestId: 1
                })

        ) {

            fail("NFCE_INVALIDATION_INDEX_INVALID");
        }

        guardModels();
    }

    function serialize(record) {

        return {

            invalidationId: String(record._id),

            storeId: String(record.store),

            actorId: String(record.actorId),

            issuerCnpj: record.issuerCnpj,

            series: record.series,

            firstNumber: record.firstNumber,

            lastNumber: record.lastNumber,

            requestId: record.requestId,

            requestHash: record.requestHash,

            status: record.status,

            cStat: record.cStat,

            protocol: record.protocol || null,

            numbersProtected:

                record.lastNumber -
                record.firstNumber + 1,

            simulation: true,

            simulatedInvalidation:

                record.status === "simulated_invalidated",

            invalidated: false,

            transmitted: false,

            automaticRetry: false,

            emissionEnabled: false
        };
    }

    function checkReplay(record, request, responseHash) {

        if (

            String(record.store) !== request.storeId ||

            record.requestHash !== request.requestHash ||

            record.responseHash !== responseHash ||

            record.simulation !== true ||

            record.invalidated !== false ||

            record.transmitted !== false ||

            record.emissionEnabled !== false

        ) {

            fail("NFCE_INVALIDATION_LEDGER_CONFLICT");
        }

        return serialize(record);
    }

    // =====================================
    // REGISTRAR E BLOQUEAR NUMERACAO
    // =====================================

    async function recordSimulation({

        input,

        responseXml

    }) {

        guardModels();

        if (

            typeof responseXml !== "string" ||

            Buffer.byteLength(
                responseXml,
                "utf8"
            ) > 524288

        ) {

            fail("NFCE_INVALIDATION_RESPONSE_INVALID");
        }

        input = structuredClone(input);

        const request =
            prepareExperimentalInvalidation(input);

        const result =
            interpretExperimentalInvalidation({

                request,

                responseXml,

                experimentalInvalidationTest: true
            });

        const responseHash =
            hash(responseXml);

        await ensureIndexes();

        const requestFilter = {

            environment: "homologation",

            requestId: request.requestId
        };

        const sequence = {

            issuerCnpj: request.issuerCnpj,

            environment: "homologation",

            documentModel: 65,

            series: request.series
        };

        const session =
            await connection.startSession();

        try {

            let output;

            await session.withTransaction(async () => {

                guardModels();

                const existing =
                    await attemptModel.findOne(

                        requestFilter

                    ).session(session).lean();

                if (existing) {

                    output = checkReplay(

                        existing,

                        request,

                        responseHash
                    );

                    return;
                }

                // Conferir limites da quebra experimental.

                for (const number of [

                    input.evidence.lowerUsedNumber,

                    input.evidence.upperUsedNumber

                ]) {

                    const boundary =
                        await reservationModel.findOne({

                            ...sequence,

                            number,

                            status: "reserved"

                        }).session(session).lean();

                    if (!boundary) {

                        fail("NFCE_INVALIDATION_GAP_UNVERIFIED");
                    }
                }

                // Nao restringir por unidade:
                // o mesmo CNPJ compartilha a numeracao.

                const protectedNumber =
                    await reservationModel.findOne({

                        ...sequence,

                        number: {

                            $gte: request.firstNumber,

                            $lte: request.lastNumber
                        }

                    }).session(session).lean();

                if (protectedNumber) {

                    fail("NFCE_INVALIDATION_NUMBER_PROTECTED");
                }

                const holds = [];

                for (

                    let number = request.firstNumber;

                    number <= request.lastNumber;

                    number++

                ) {

                    holds.push({

                        ...sequence,

                        store: request.storeId,

                        number,

                        operationId: crypto.randomUUID(),

                        operationHash:
                            request.requestHash,

                        status: "invalidation_hold",

                        emissionEnabled: false
                    });
                }

                const [attempt] =
                    await attemptModel.create([{

                        ...requestFilter,

                        ...sequence,

                        store: request.storeId,

                        actorId: request.actorId,

                        firstNumber: request.firstNumber,

                        lastNumber: request.lastNumber,

                        requestHash: request.requestHash,

                        evidenceHash: request.evidenceHash,

                        responseHash,

                        requestSnapshot: request,

                        evidence: input.evidence,

                        responseXml,

                        status: result.status,

                        cStat: result.cStat ?? null,

                        protocol: result.protocol || "",

                        receivedAt: result.receivedAt || "",

                        simulation: true,

                        invalidated: false,

                        transmitted: false,

                        emissionEnabled: false

                    }], { session });

                await reservationModel.insertMany(

                    holds,

                    {

                        session,

                        ordered: true
                    }
                );

                output = serialize(attempt);

            }, {

                readConcern: {

                    level: "snapshot"
                },

                writeConcern: {

                    w: "majority"
                }
            });

            guardModels();

            return output;

        } catch (error) {

            if (error.code !== 11000) {

                throw error;
            }

            guardModels();

            const existing =
                await attemptModel.findOne(
                    requestFilter
                ).lean();

            if (!existing) {

                fail("NFCE_INVALIDATION_NUMBER_PROTECTED");
            }

            return checkReplay(

                existing,

                request,

                responseHash
            );

        } finally {

            await session.endSession();
        }
    }

    // =====================================
    // CONSULTAR AUDITORIA
    // =====================================

    async function getSummary({

        storeId,

        actor,

        requestId

    }) {

        guardModels();

        authorize(storeId, actor);

        if (

            typeof requestId !== "string" ||

            !/^ID\d{41}$/.test(requestId)

        ) {

            fail("NFCE_INVALIDATION_ID_INVALID");
        }

        const record =
            await attemptModel.findOne({

                store: storeId,

                requestId,

                environment: "homologation",

                simulation: true

            }).lean();

        guardModels();

        return record
            ? serialize(record)
            : null;
    }

    const reserve =
        createMongoNumberingService({

            model: reservationModel
        });

    return Object.freeze({

        ensureIndexes,

        recordSimulation,

        getSummary,

        async reserve(input) {

            guardModels();

            return reserve(input);
        },

        reservationModel,

        attemptModel
    });
}

module.exports = {

    createExperimentalReservationSchema,

    createExperimentalInvalidationLedger
};

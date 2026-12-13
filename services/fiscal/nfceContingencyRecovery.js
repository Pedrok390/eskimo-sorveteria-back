
"use strict";

const {
    isApprovalEnvironment
} = require("../../config/environment");

const {
    buildQueueSummary,

    verifyArchivedContingency
} = require("./nfceContingencyQueue");

const {
    createTransmissionService
} = require("./nfceTransmission");

const {
    verifySignedXml
} = require("./nfceXmlIntegrity");

const {
    readSignedDigest,

    parseAuthorizationProtocol
} = require("./nfceTransmissionResponse");

function fail(code) {

    throw Object.assign(
        new Error(code),
        { code }
    );
}

function identifier(value) {

    if (

        typeof value !== "string" ||

        !/^[a-f0-9]{24}$/.test(value)

    ) {

        fail("NFCE_CONTINGENCY_RECOVERY_ID_INVALID");
    }

    return value;
}

// =====================================
// ALERTAS OPERACIONAIS
// =====================================

function classifyOperationalAlert(issuedAt, now = Date.now()) {

    const issued = Date.parse(issuedAt);

    if (

        !Number.isFinite(issued) ||

        !Number.isFinite(now) ||

        now < issued

    ) {

        fail("NFCE_CONTINGENCY_ALERT_DATE_INVALID");
    }

    const ageMs = now - issued;

    return {

        elapsedMinutes: Math.floor(ageMs / 60000),

        level:

            ageMs >= 86400000

                ? "critical"

                : ageMs >= 72000000

                    ? "warning"

                    : "normal",

        operationalOnly: true,

        legalDeadlineVerified: false
    };
}

// =====================================
// RESUMO DA TENTATIVA
// =====================================

function summarizeAttempt(queue, document, attempt, now) {

    const alert = classifyOperationalAlert(

        queue.issuedAt,

        now
    );

    const result = {

        ...queue,

        alert,

        attemptId: null,

        transmissionStatus: "not_attempted",

        reconciliationRequired: false,

        simulatedAuthorization: false,

        authorized: false,

        transmitted: false,

        automaticRetry: false,

        emissionEnabled: false
    };

    if (!attempt) {

        return result;
    }

    if (

        !document ||

        String(attempt.store) !== queue.storeId ||

        String(attempt.documentId) !== queue.documentId ||

        attempt.accessKey !== document.accessKey ||

        attempt.xmlHash !== document.xmlHash ||

        attempt.simulation !== true ||

        attempt.environment !== "homologation"

    ) {

        fail("NFCE_CONTINGENCY_ATTEMPT_CONFLICT");
    }

    result.attemptId = String(attempt._id);

    result.transmissionStatus = attempt.status;

    if (attempt.status === "authorized") {

        const protocol =
            parseAuthorizationProtocol(

                attempt.protocolXml,

                {

                    accessKey: document.accessKey,

                    digest: readSignedDigest(

                        document.signedXml,

                        document.accessKey
                    )
                }
            );

        if (

            attempt.cStat !== 100 ||

            protocol.protocol !== attempt.protocol ||

            protocol.receivedAt !== attempt.receivedAt ||

            Date.parse(protocol.receivedAt) <
                Date.parse(queue.issuedAt)

        ) {

            fail("NFCE_CONTINGENCY_PROTOCOL_CONFLICT");
        }

        result.status = "simulated_authorized";

        result.simulatedAuthorization = true;

        result.protocol = protocol.protocol;

        result.alert.simulationCompleted = true;

        return result;
    }

    if (

        !["awaiting_result", "unknown", "review_required"]
            .includes(attempt.status)

    ) {

        fail("NFCE_CONTINGENCY_ATTEMPT_CONFLICT");
    }

    result.status = "reconciliation_required";

    result.reconciliationRequired = true;

    result.cStat = attempt.cStat ?? null;

    return result;
}

// =====================================
// SERVICO INTERNO DE RECUPERACAO
// =====================================

function createExperimentalContingencyRecovery({

    bindingModel,

    reservationModel,

    documentModel,

    attemptModel,

    scenario

}) {

    function guard() {

        const db = bindingModel.db;

        const match = bindingModel.collection.name.match(

            /^nfce_pdv_binding_test_([a-f0-9]{24})$/

        );

        if (

            !isApprovalEnvironment(
                db,
                "FISCAL_CERTIFICATE_TEST_ENABLED"
            ) ||

            !isApprovalEnvironment(
                db,
                "PDV_TEST_ENABLED"
            ) ||

            !match ||

            reservationModel.db !== db ||

            documentModel.db !== db ||

            attemptModel.db !== db ||

            reservationModel.collection.name !==
                "nfce_pdv_reservation_test_" + match[1] ||

            documentModel.collection.name !==
                "nfce_pdv_document_test_" + match[1] ||

            attemptModel.collection.name !==
                "nfce_transmission_test_" + match[1]

        ) {

            fail("NFCE_CONTINGENCY_RECOVERY_ENVIRONMENT_INVALID");
        }
    }

    guard();

    const transmission = createTransmissionService({

        attemptModel,

        documentModel,

        simulation: true,

        experimentalContingencyTest: true,

        contingencyScenario: scenario
    });

    async function readContext({ storeId, saleId }) {

        guard();

        storeId = identifier(storeId);

        saleId = identifier(saleId);

        const binding = await bindingModel.findOne({

            store: storeId,

            saleId

        }).select("+contingencyContext").lean();

        if (!binding || binding.emissionType !== 9) {

            return null;
        }

        const reservation = await reservationModel.findOne({

            store: storeId,

            operationId: binding.operationId

        }).lean();

        const document = reservation

            ? await documentModel.findOne({

                store: storeId,

                reservationId: reservation._id

            }).select("+signedXml").lean()

            : null;

        const queue = buildQueueSummary(

            binding,

            reservation,

            document
        );

        if (document) {

            verifyArchivedContingency(

                binding,

                reservation,

                document
            );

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

                fail("NFCE_CONTINGENCY_RECOVERY_INTEGRITY");
            }
        }

        const attempt = document

            ? await attemptModel.findOne({

                store: storeId,

                documentId: document._id

            }).select("+protocolXml").lean()

            : null;

        guard();

        return {

            queue,

            document,

            attempt
        };
    }

    async function getSummary(input) {

        const context = await readContext(input);

        if (!context) {

            return null;
        }

        return summarizeAttempt(

            context.queue,

            context.document,

            context.attempt,

            Date.now()
        );
    }

    async function simulateTransmission(input) {

        const summary = await getSummary(input);

        if (!summary?.documentId) {

            fail("NFCE_CONTINGENCY_DOCUMENT_REQUIRED");
        }

        if (summary.attemptId) {

            // Nunca repetir envio automatico.

            return summary;
        }

        guard();

        await transmission.transmit({

            storeId: summary.storeId,

            documentId: summary.documentId
        });

        return getSummary(input);
    }

    async function reconcileSimulation(input) {

        const summary = await getSummary(input);

        if (!summary?.attemptId) {

            fail("NFCE_CONTINGENCY_ATTEMPT_REQUIRED");
        }

        if (summary.simulatedAuthorization) {

            return summary;
        }

        guard();

        await transmission.reconcile({

            storeId: summary.storeId,

            documentId: summary.documentId
        });

        return getSummary(input);
    }

    return Object.freeze({

        getSummary,

        simulateTransmission,

        reconcileSimulation
    });
}

module.exports = {

    classifyOperationalAlert,

    summarizeAttempt,

    createExperimentalContingencyRecovery
};

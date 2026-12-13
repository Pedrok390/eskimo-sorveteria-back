
"use strict";

const crypto = require("node:crypto");

const {
    validateEligibility,
    buildContingencyAccessKey,
    assertContingencyXml
} = require("./nfceContingency");

const {
    buildAccessKey
} = require("./nfceDraft");

function fail(code) {

    throw Object.assign(
        new Error(code),
        { code }
    );
}

function normalizeContingencyRequest(input) {

    if (input === undefined) {

        return null;
    }

    if (

        !input ||

        input.experimentalContingencyTest !== true ||

        typeof input.justification !== "string" ||

        Object.keys(input).some(key =>

            ![

                "experimentalContingencyTest",

                "reason",

                "justification"

            ].includes(key)
        )

    ) {

        fail("NFCE_CONTINGENCY_TEST_REQUIRED");
    }

    const justification =
        input.justification.trim();

    if (

        justification.length < 15 ||

        justification.length > 255 ||

        /[\x00-\x1F\x7F]/.test(justification)

    ) {

        fail("NFCE_CONTINGENCY_JUSTIFICATION_INVALID");
    }

    const context = {

        environment: "homologation",

        experimentalContingencyTest: true,

        simulation: true,

        normalTransmissionState:
            "never_submitted",

        numberState:
            "unused_test_number",

        reason: input.reason,

        justification
    };

    validateEligibility(context);

    return context;
}

// =====================================
// IMPEDIR TROCA DE TIPO DE EMISSAO
// =====================================

function assertBindingMode(binding, context) {

    const expected = context ? 9 : 1;

    if ((binding.emissionType ?? 1) !== expected) {

        fail("NFCE_PDV_EMISSION_MODE_CONFLICT");
    }

    if (!context) {

        if (binding.contingencyContext != null) {

            fail("NFCE_PDV_CONTINGENCY_CONTEXT_CONFLICT");
        }

        return true;
    }

    const stored = binding.contingencyContext;

    if (

        !stored ||

        stored.reason !== context.reason ||

        stored.justification !== context.justification ||

        stored.startedAt !== binding.issuedAt

    ) {

        fail("NFCE_PDV_CONTINGENCY_CONTEXT_CONFLICT");
    }

    validateEligibility(stored);

    return true;
}

// =====================================
// HASH DA OPERACAO
// =====================================

function bindingOperationHash(binding) {

    const snapshot = {

        operationId: binding.operationId,

        saleSnapshotHash:
            binding.saleSnapshotHash,

        issuerCnpj: binding.issuerCnpj,

        issuedAt: binding.issuedAt,

        numericCode: binding.numericCode,

        series: binding.series
    };

    // Preservar hashes das operacoes normais
    // ja existentes.

    if (binding.emissionType === 9) {

        assertBindingMode(

            binding,

            binding.contingencyContext
        );

        snapshot.emissionType = 9;

        snapshot.contingencyContext =
            binding.contingencyContext;
    }

    return crypto

        .createHash("sha256")

        .update(JSON.stringify(snapshot))

        .digest("hex");
}

function expectedContingencyKey(binding, reservation) {

    return buildContingencyAccessKey(

        buildAccessKey({

            cnpj: binding.issuerCnpj,

            issuedAt: binding.issuedAt,

            series: binding.series,

            number: reservation.number,

            numericCode: binding.numericCode
        })
    );
}

// =====================================
// CONSULTAR ESTADO DA FILA
// =====================================

function buildQueueSummary(
    binding,
    reservation,
    document
) {

    if (

        binding?.environment !== "homologation" ||

        binding.experimental !== true ||

        binding.emissionEnabled !== false ||

        binding.emissionType !== 9

    ) {

        fail("NFCE_CONTINGENCY_QUEUE_BINDING_INVALID");
    }

    assertBindingMode(

        binding,

        binding.contingencyContext
    );

    if (reservation) {

        if (

            String(reservation.store) !==
                String(binding.store) ||

            reservation.issuerCnpj !==
                binding.issuerCnpj ||

            reservation.environment !==
                "homologation" ||

            reservation.documentModel !== 65 ||

            reservation.series !== binding.series ||

            reservation.operationId !==
                binding.operationId ||

            reservation.operationHash !==
                bindingOperationHash(binding) ||

            reservation.status !== "reserved" ||

            reservation.emissionEnabled !== false ||

            !Number.isSafeInteger(reservation.number) ||

            reservation.number < 1 ||

            reservation.number > 999999999

        ) {

            fail("NFCE_CONTINGENCY_QUEUE_RESERVATION_INVALID");
        }
    }

    if (document) {

        if (

            !reservation ||

            String(document.store) !==
                String(binding.store) ||

            String(document.reservationId) !==
                String(reservation._id) ||

            document.operationId !==
                binding.operationId ||

            document.operationHash !==
                reservation.operationHash ||

            document.environment !== "homologation" ||

            document.documentModel !== 65 ||

            document.accessKey !==
                expectedContingencyKey(
                    binding,
                    reservation
                ) ||

            document.signatureVerified !== true ||

            document.schemaValidated !== true ||

            document.qrCodePresent !== true ||

            document.status !== "signed_offline" ||

            document.authorized !== false ||

            document.transmitted !== false ||

            document.emissionEnabled !== false ||

            !Number.isSafeInteger(document.totalCents) ||

            document.totalCents <= 0

        ) {

            fail("NFCE_CONTINGENCY_QUEUE_DOCUMENT_INVALID");
        }
    }

    return {

        bindingId: String(binding._id),

        storeId: String(binding.store),

        saleId: String(binding.saleId),

        orderId: String(binding.orderId),

        reservationId:

            reservation

                ? String(reservation._id)

                : null,

        documentId:

            document

                ? String(document._id)

                : null,

        series: binding.series,

        number:
            reservation?.number ?? null,

        accessKey:
            document?.accessKey ?? null,

        issuedAt: binding.issuedAt,

        totalCents:
            document?.totalCents ?? null,

        operationalAlertAt:

            new Date(

                Date.parse(binding.issuedAt) +
                    86400000

            ).toISOString(),

        legalDeadlineVerified: false,

        status:

            document

                ? "pending_transmission"

                : reservation

                    ? "pending_signature"

                    : "pending_numbering",

        contingency: true,

        emissionType: 9,

        experimental: true,

        queued: Boolean(document),

        signatureVerified: Boolean(document),

        authorized: false,

        transmitted: false,

        automaticRetry: false,

        emissionEnabled: false
    };
}

// =====================================
// CONFERIR XML ARMAZENADO
// =====================================

function verifyArchivedContingency(
    binding,
    reservation,
    document
) {

    buildQueueSummary(

        binding,

        reservation,

        document
    );

    assertContingencyXml({

        ...document,

        contingency: true,

        simulation: true,

        emissionType: 9,

        numberReserved: false,

        contingencyIssuedAt:
            binding.issuedAt,

        contingencyStartedAt:
            binding.contingencyContext.startedAt,

        contingencyReason:
            binding.contingencyContext.reason,

        contingencyJustification:
            binding.contingencyContext.justification

    }, document.signedXml);

    return true;
}

module.exports = {

    normalizeContingencyRequest,

    assertBindingMode,

    bindingOperationHash,

    buildQueueSummary,

    verifyArchivedContingency
};

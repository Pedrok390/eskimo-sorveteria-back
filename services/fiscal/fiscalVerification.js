"use strict";

const {

    createSecurityEvidence

} = require("./verificationSecurityEvidence");

const path = require("node:path");

const {
    withFiscalCertificate
} = require("./certificateAccess");

const {
    runIsolatedWorker
} = require("./acbrProcess");

// =====================================
// CONFIGURACOES
// =====================================

const WORKER_PATH = path.join(
    __dirname,
    "fiscalVerificationWorker.js"
);

const TIMEOUT = 45000;

const ALLOWED_WORKER_ERRORS = new Set([

    "FISCAL_WORKER_INPUT_INVALID",

    "FISCAL_WORKER_PLATFORM_INVALID",

    "FISCAL_WORKER_INSTALLATION_INVALID",

    "FISCAL_WORKER_INITIALIZATION_FAILED",

    "FISCAL_WORKER_CONFIGURATION_FAILED",

    "FISCAL_WORKER_CERTIFICATE_FAILED",

    "FISCAL_WORKER_VERIFICATION_FAILED",

    "FISCAL_WORKER_FINALIZATION_FAILED",

    "ACBR_WORKER_TIMEOUT",

    "ACBR_WORKER_START_FAILED",

    "ACBR_WORKER_PROCESS_ERROR",

    "ACBR_WORKER_EXIT_FAILED",

    "ACBR_WORKER_NO_RESPONSE",

    "ACBR_WORKER_RESPONSE_INVALID",

    "ACBR_WORKER_DUPLICATE_RESPONSE",

    "ACBR_WORKER_CLEANUP_FAILED",

    "ACBR_WORKER_IPC_FAILED"
]);

// =====================================
// ERROS CONTROLADOS
// =====================================

function fail(code) {
    throw Object.assign(
        new Error(code),
        { code }
    );
}

function safeWorkerError(code) {

    return ALLOWED_WORKER_ERRORS.has(code)

        ? code

        : "FISCAL_VERIFICATION_FAILED";
}

// =====================================
// VALIDAR RESULTADO DO PROCESSO FILHO
// =====================================

function validateVerificationResponse(response) {

    if (response?.ok !== true) {

        fail(
            safeWorkerError(response?.code)
        );
    }

    const data = response.data;

    if (
        !data ||

        data.environment !== "homologation" ||

        data.documentModel !== 65 ||

        data.emissionEnabled !== false ||

        typeof data.ownershipVerified !== "boolean"
    ) {
        fail("FISCAL_VERIFICATION_RESPONSE_INVALID");
    }

    // ---------------------------------
    // TITULARIDADE DIVERGENTE
    // ---------------------------------

    if (!data.ownershipVerified) {

        if (data.serviceStatus !== null) {
            fail(
                "FISCAL_VERIFICATION_RESPONSE_INVALID"
            );
        }

        return {

            environment: "homologation",

            documentModel: 65,

            ownershipVerified: false,

            serviceOperational: false,

            serviceStatus: null,

            emissionEnabled: false
        };
    }

    // ---------------------------------
    // STATUS SEFAZ
    // ---------------------------------

    const status = data.serviceStatus;

    if (
        !status ||

        status.environment !== "homologation" ||

        status.tpAmb !== 2 ||

        status.cUF !== 33 ||

        !Number.isInteger(status.cStat) ||

        status.cStat < 100 ||

        status.cStat > 999 ||

        status.operational !==
            (status.cStat === 107)
    ) {
        fail("FISCAL_VERIFICATION_RESPONSE_INVALID");
    }

    return {

        environment: "homologation",

        documentModel: 65,

        ownershipVerified: true,

        serviceOperational:
            status.operational,

        serviceStatus: {

            cStat: status.cStat,

            tpAmb: 2,

            cUF: 33
        },

        emissionEnabled: false
    };
}

// =====================================
// CRIAR SERVICO
// =====================================

function createFiscalVerification({
    publicCertificateExtractor,
    chainVerifier,


    certificateAccess: rawCertificateAccess,

    workerRunner

}) {

    // =====================================
    // SEGURANCA OBRIGATORIA DO CERTIFICADO
    // =====================================

    const {

        createChainProtectedAccess

    } = require("./certificateChainGate");

    const certificateAccess =
        createChainProtectedAccess({

            certificateAccess:
                rawCertificateAccess,

            publicCertificateExtractor,

            chainVerifier
        });



    // Uma verificacao simultanea por
    // instancia do servico.

    let busy = false;

    return async function verify(storeId, expectedSnapshot = null) {

        if (busy) {
            fail("FISCAL_VERIFICATION_BUSY");
        }

        busy = true;

        try {

            let securityEvidence = null;

            const response =
                await certificateAccess(

                    storeId,

                    async (material, securityApproval) => {

                        // A evidencia pertence a esta
                        // operacao e ao mesmo certificado
                        // que sera utilizado pelo ACBr.

                        securityEvidence =
                            createSecurityEvidence(
                                securityApproval
                            );

                        const input = {

                            pfx:
                                material.pfx
                                    .toString("base64"),

                            password:
                                material.password,

                            serialNumber:
                                material.serialNumber,

                            issuerCnpj:
                                material.issuerCnpj
                        };

                        try {

                            return await workerRunner({

                                workerPath: WORKER_PATH,

                                input,

                                timeoutMs: TIMEOUT
                            });

                        } catch (error) {

                            return {

                                ok: false,

                                code: safeWorkerError(
                                    error.code
                                )
                            };

                        } finally {

                            input.pfx = null;
                            input.password = null;
                        }
                    },
                    expectedSnapshot
                );

            const result =
                validateVerificationResponse(
                    response
                );

            if (!securityEvidence) {

                fail(
                    "FISCAL_SECURITY_EVIDENCE_INVALID"
                );
            }

            return {

                ...result,

                securityEvidence
            };

        } finally {

            busy = false;
        }
    };
}

// =====================================
// SERVICO DEFINITIVO
// =====================================

const verifyFiscalStore =
    createFiscalVerification({

        certificateAccess:
            withFiscalCertificate,

        workerRunner:
            runIsolatedWorker
    });

module.exports = {

    createFiscalVerification,

    validateVerificationResponse,

    verifyFiscalStore
};

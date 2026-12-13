"use strict";

const {

    TRUSTED_ROOTS,

    extractPublicCertificate,

    verifyCertificateChain

} = require("./certificateChain");

// =====================================
// ERROS CONTROLADOS
// =====================================

function fail(code) {

    throw Object.assign(

        new Error(code),

        { code }
    );
}

// =====================================
// VALIDAR APROVACAO DE SEGURANCA
// =====================================

function validateSecurityApproval(result) {

    if (

        !result ||

        typeof result !== "object" ||

        Array.isArray(result) ||

        result.chainVerified !== true ||

        result.revocationVerified !== true ||

        result.officialRootMatched !== true ||

        result.revocationMode !== "Online" ||

        result.emissionEnabled !== false ||

        !Number.isInteger(result.chainElements) ||

        result.chainElements < 2 ||

        typeof result.rootFingerprint256 !== "string" ||

        !/^[A-F0-9]{64}$/.test(
            result.rootFingerprint256
        ) ||

        !Object.hasOwn(

            TRUSTED_ROOTS,

            result.rootFingerprint256
        ) ||

        TRUSTED_ROOTS[result.rootFingerprint256] !==
            result.rootVersion
    ) {

        fail("FISCAL_CHAIN_APPROVAL_INVALID");
    }

    return {

        chainVerified: true,

        revocationVerified: true,

        officialRootMatched: true,

        rootVersion:
            result.rootVersion,

        rootFingerprint256:
            result.rootFingerprint256,

        chainElements:
            result.chainElements,

        revocationMode:
            "Online",

        emissionEnabled:
            false
    };
}

// =====================================
// PROTEGER ACESSO AO CERTIFICADO
// =====================================

function createChainProtectedAccess({

    certificateAccess,

    publicCertificateExtractor =
        extractPublicCertificate,

    chainVerifier =
        verifyCertificateChain

}) {

    if (

        typeof certificateAccess !== "function" ||

        typeof publicCertificateExtractor !== "function" ||

        typeof chainVerifier !== "function"

    ) {

        fail("FISCAL_CHAIN_DEPENDENCY_INVALID");
    }

    return async function protectedCertificateAccess(

        storeId,

        operation,

        ...options

    ) {

        if (typeof operation !== "function") {

            fail("FISCAL_CHAIN_OPERATION_INVALID");
        }

        return certificateAccess(

            storeId,

            async (material, ...context) => {

                // =====================
                // EXTRAIR PARTE PUBLICA
                // =====================

                const publicCertificate =
                    publicCertificateExtractor(
                        material
                    );

                if (

                    !Buffer.isBuffer(publicCertificate) ||

                    publicCertificate.length === 0 ||

                    publicCertificate.length > 65536

                ) {

                    fail(
                        "FISCAL_PUBLIC_CERTIFICATE_INVALID"
                    );
                }

                // =====================
                // VALIDAR CADEIA
                // =====================

                const securityResult =
                    await chainVerifier(
                        publicCertificate
                    );

                const securityApproval =
                    validateSecurityApproval(
                        securityResult
                    );

                // =====================
                // SOMENTE APOS APROVACAO
                // EXECUTAR OPERACAO FISCAL
                // =====================

                return operation(

                    material,

                    securityApproval,

                    ...context
                );
            },

            ...options
        );
    };
}

module.exports = {

    validateSecurityApproval,

    createChainProtectedAccess
};

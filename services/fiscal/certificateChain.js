"use strict";

const fs = require("node:fs");

const os = require("node:os");
const path = require("node:path");
const tls = require("node:tls");

const {
    X509Certificate
} = require("node:crypto");

const {
    execFile
} = require("node:child_process");

const {
    isApprovalEnvironment
} = require("../../config/environment");

const {
    buildFiscalProcessEnvironment
} = require("./acbrProcess");

// =====================================
// RAIZES OFICIAIS AUTORIZADAS
// =====================================

const TRUSTED_ROOTS = Object.freeze({

    CAA53FC6091C6951887C976E378F6EF89AA6377C55D97B6475422B71ED7E9B17:
        "v5"
});

const MAX_CERTIFICATE_SIZE = 65536;

const PROCESS_TIMEOUT = 60000;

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
// PROTEGER AMBIENTE
// =====================================

function guard() {

    const mongoose = require("mongoose");

    if (
        process.platform !== "win32" ||

        process.env.APPROVAL_DATABASE !==
            "eskimo_approval_test" ||

        !isApprovalEnvironment(

            mongoose.connection,

            "FISCAL_CERTIFICATE_TEST_ENABLED"
        )
    ) {

        fail(
            "FISCAL_APPROVAL_ENVIRONMENT_REQUIRED"
        );
    }
}

// =====================================
// EXTRAIR CERTIFICADO PUBLICO
// =====================================

function extractPublicCertificate(material) {

    let socket;

    try {

        const context = tls.createSecureContext({

            pfx: material.pfx,

            passphrase: material.password,

            minVersion: "TLSv1.2"
        });

        socket = new tls.TLSSocket(

            undefined,

            {

                secureContext: context,

                isServer: true
            }
        );

        const certificate =
            socket.getX509Certificate();

        if (
            !certificate ||

            certificate.ca !== false ||

            certificate.serialNumber !==
                material.serialNumber ||

            !Buffer.isBuffer(certificate.raw) ||

            certificate.raw.length === 0 ||

            certificate.raw.length >
                MAX_CERTIFICATE_SIZE
        ) {

            fail(
                "FISCAL_PUBLIC_CERTIFICATE_INVALID"
            );
        }

        return Buffer.from(
            certificate.raw
        );

    } catch {

        fail(
            "FISCAL_PUBLIC_CERTIFICATE_INVALID"
        );

    } finally {

        socket?.destroy();
    }
}

// =====================================
// VALIDAR CERTIFICADO PUBLICO DER
// =====================================

function validatePublicDer(value) {

    if (

        !Buffer.isBuffer(value) ||

        value.length === 0 ||

        value.length > MAX_CERTIFICATE_SIZE

    ) {

        fail(
            "FISCAL_PUBLIC_CERTIFICATE_INVALID"
        );
    }

    try {

        const certificate =
            new X509Certificate(value);

        if (

            certificate.ca !== false ||

            !certificate.raw.equals(value)

        ) {

            fail(
                "FISCAL_PUBLIC_CERTIFICATE_INVALID"
            );
        }

    } catch {

        fail(
            "FISCAL_PUBLIC_CERTIFICATE_INVALID"
        );
    }
}

// =====================================
// LOCALIZAR MECANISMO WINDOWS
// =====================================

function getPowerShell(environment) {

    const root =
        environment.SystemRoot;

    if (
        typeof root !== "string" ||
        !path.isAbsolute(root)
    ) {

        fail("FISCAL_CHAIN_PLATFORM_INVALID");
    }

    const executable = path.join(

        root,

        "System32",

        "WindowsPowerShell",

        "v1.0",

        "powershell.exe"
    );

    if (!fs.existsSync(executable)) {

        fail("FISCAL_CHAIN_PLATFORM_INVALID");
    }

    return executable;
}

// =====================================
// PROCESSO ASSINCRONO
// =====================================

function runWindowsChain(
    publicCertificate,
    temporaryDirectory
) {

    const environment =
        buildFiscalProcessEnvironment(
            temporaryDirectory
        );

    const executable =
        getPowerShell(environment);

    const filename = path.join(

        __dirname,

        "certificateChainCheck.ps1"
    );

    let script;

    try {

        script = fs.readFileSync(
            filename,
            "utf8"
        );

    } catch {

        fail("FISCAL_CHAIN_SCRIPT_UNAVAILABLE");
    }

    const command = Buffer.from(

        script,

        "utf16le"

    ).toString("base64");

    return new Promise((resolve, reject) => {

        function rejectCode(code) {

            reject(

                Object.assign(
                    new Error(code),
                    { code }
                )
            );
        }

        let child;

        let inputFailure = false;

        try {

            child = execFile(

                executable,

                [

                    "-NoLogo",

                    "-NoProfile",

                    "-NonInteractive",

                    "-EncodedCommand",

                    command
                ],

                {

                    encoding: "utf8",

                    timeout: PROCESS_TIMEOUT,

                    killSignal: "SIGKILL",

                    maxBuffer: 65536,

                    windowsHide: true,

                    shell: false,

                    cwd: path.dirname(executable),

                    env: environment
                },

                (error, stdout) => {

                    if (inputFailure) {

                        rejectCode(
                            "FISCAL_CHAIN_INPUT_FAILED"
                        );

                        return;
                    }

                    if (error) {

                        rejectCode(

                            error.killed

                                ? "FISCAL_CHAIN_TIMEOUT_OR_ABORT"

                                : "FISCAL_CHAIN_PROCESS_FAILED"
                        );

                        return;
                    }

                    try {

                        const result = JSON.parse(

                            String(stdout || "")
                                .replace(/^\uFEFF/, "")
                                .trim()
                        );

                        resolve(result);

                    } catch {

                        rejectCode(
                            "FISCAL_CHAIN_RESPONSE_INVALID"
                        );
                    }
                }
            );

            child.stdin.on("error", () => {

                inputFailure = true;

                try {

                    child.kill("SIGKILL");

                } catch {}
            });

            // Somente o certificado publico
            // sera encaminhado pelo stdin.

            child.stdin.end(

                publicCertificate.toString(
                    "base64"
                )
            );

        } catch {

            if (child?.pid) {

                inputFailure = true;

                try {

                    child.kill("SIGKILL");

                } catch {}

                return;
            }

            rejectCode(
                "FISCAL_CHAIN_PROCESS_FAILED"
            );
        }
    });
}

// =====================================
// VALIDAR RESPOSTA WINDOWS
// =====================================

function validateChainResponse(result) {

    if (

        !result ||

        typeof result !== "object" ||

        Array.isArray(result) ||

        result.ok !== true ||

        typeof result.chainValid !== "boolean" ||

        !Number.isInteger(result.chainElements) ||

        result.chainElements < 1 ||

        !Number.isInteger(result.statusFlags) ||

        result.statusFlags < 0 ||

        result.statusFlags > 2147483647 ||

        !Array.isArray(result.statuses) ||

        !result.statuses.every(status =>

            typeof status === "string" &&

            /^[A-Za-z0-9_, ]{1,256}$/.test(status)
        )

    ) {

        fail("FISCAL_CHAIN_RESPONSE_INVALID");
    }

    // ---------------------------------
    // CONFERIR POLITICA DE SEGURANCA
    // ---------------------------------

    if (

        result.revocationMode !== "Online" ||

        result.revocationScope !== "ExcludeRoot" ||

        result.verificationFlags !== "NoFlag"

    ) {

        fail("FISCAL_CHAIN_POLICY_INVALID");
    }

    if (result.privateKeyPresent !== false) {

        fail("FISCAL_CHAIN_PRIVATE_KEY_DETECTED");
    }

    if (result.leafMatches !== true) {

        fail("FISCAL_CHAIN_LEAF_MISMATCH");
    }

    // ---------------------------------
    // CLASSIFICAR ERROS DE SEGURANCA
    // ---------------------------------

    const REVOKED = 4;

    const UNTRUSTED_ROOT = 32;

    const REVOCATION_UNKNOWN = 64;

    const PARTIAL_CHAIN = 65536;

    const OFFLINE_REVOCATION = 16777216;

    if (result.statusFlags & REVOKED) {

        fail("FISCAL_CHAIN_REVOKED");
    }

    if (

        result.statusFlags &

        (REVOCATION_UNKNOWN | OFFLINE_REVOCATION)

    ) {

        fail("FISCAL_CHAIN_REVOCATION_UNKNOWN");
    }

    if (

        result.statusFlags &

        (UNTRUSTED_ROOT | PARTIAL_CHAIN)

    ) {

        fail("FISCAL_CHAIN_UNTRUSTED");
    }

    if (

        result.chainValid !== true ||

        result.statusFlags !== 0 ||

        result.statuses.length !== 0 ||

        result.chainElements < 2

    ) {

        fail("FISCAL_CHAIN_INVALID");
    }

    // ---------------------------------
    // CONFIRMAR RAIZ OFICIAL
    // ---------------------------------

    const fingerprint =
        result.rootFingerprint256;

    if (

        typeof fingerprint !== "string" ||

        !/^[A-F0-9]{64}$/.test(fingerprint)

    ) {

        fail("FISCAL_CHAIN_RESPONSE_INVALID");
    }

    if (

        !Object.hasOwn(

            TRUSTED_ROOTS,

            fingerprint
        )

    ) {

        fail("FISCAL_CHAIN_ROOT_NOT_ALLOWED");
    }

    // ---------------------------------
    // RETORNAR SOMENTE DADOS AUTORIZADOS
    // ---------------------------------

    return {

        chainVerified: true,

        revocationVerified: true,

        officialRootMatched: true,

        rootVersion:
            TRUSTED_ROOTS[fingerprint],

        rootFingerprint256:
            fingerprint,

        chainElements:
            result.chainElements,

        revocationMode: "Online",

        emissionEnabled: false
    };
}

// =====================================
// SERVICO PUBLICO INTERNO
// =====================================

async function verifyCertificateChain(
    publicCertificate
) {

    guard();

    validatePublicDer(
        publicCertificate
    );

    const temporaryDirectory =
        fs.mkdtempSync(

            path.join(

                os.tmpdir(),

                "eskimo-fiscal-chain-"
            )
        );

    let response;

    try {

        response = await runWindowsChain(

            publicCertificate,

            temporaryDirectory
        );

    } finally {

        try {

            fs.rmSync(

                temporaryDirectory,

                {

                    recursive: true,

                    force: true,

                    maxRetries: 3,

                    retryDelay: 100
                }
            );

        } catch {

            fail(
                "FISCAL_CHAIN_CLEANUP_FAILED"
            );
        }
    }

    guard();

    return validateChainResponse(
        response
    );
}

module.exports = {

    TRUSTED_ROOTS,

    extractPublicCertificate,

    validateChainResponse,

    verifyCertificateChain
};

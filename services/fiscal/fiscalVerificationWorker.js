"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const {
    getAcbrPaths,
    validateAcbrInstallation,
    applyHomologationConfiguration
} = require("./acbrConfiguration");

const {
    verifyCertificateOwnership,
    parseServiceStatus,
    normalizeSerial
} = require("./acbrResponses");

const {
    isValidCnpj
} = require("../../utils/validateCnpj");

// =====================================
// CONFIGURACOES
// =====================================

const ROOT = "C:\\Eskimo\\Fiscal\\ACBr";

const MAX_PFX_SIZE = 64 * 1024;

const MAX_PASSWORD_SIZE = 256;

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
// VALIDAR MATERIAL RECEBIDO
// =====================================

function validateInput(input) {

    if (
        !input ||
        typeof input !== "object" ||
        Array.isArray(input) ||

        typeof input.pfx !== "string" ||

        input.pfx.length === 0 ||

        input.pfx.length >
            Math.ceil(MAX_PFX_SIZE / 3) * 4 ||

        typeof input.password !== "string" ||

        input.password.length === 0 ||

        Buffer.byteLength(
            input.password,
            "utf8"
        ) > MAX_PASSWORD_SIZE ||

        !normalizeSerial(input.serialNumber) ||

        !isValidCnpj(input.issuerCnpj)
    ) {
        fail("FISCAL_WORKER_INPUT_INVALID");
    }

    const allowed = [
        "pfx",
        "password",
        "serialNumber",
        "issuerCnpj"
    ];

    if (
        Object.keys(input).some(
            key => !allowed.includes(key)
        )
    ) {
        fail("FISCAL_WORKER_INPUT_INVALID");
    }

    const buffer = Buffer.from(
        input.pfx,
        "base64"
    );

    try {

        if (
            !buffer.length ||
            buffer.length > MAX_PFX_SIZE ||

            buffer.toString("base64") !==
                input.pfx
        ) {
            fail("FISCAL_WORKER_INPUT_INVALID");
        }

    } finally {
        buffer.fill(0);
    }

    return true;
}

// =====================================
// CONSULTAR TITULARIDADE E SEFAZ
// =====================================

function inspectAndConsult(acbr, input) {

    const ownership =
        verifyCertificateOwnership({

            response:
                acbr.obterCertificados(),

            expectedSerial:
                input.serialNumber,

            issuerCnpj:
                input.issuerCnpj
        });

    // Certificado divergente nunca deve
    // prosseguir para a consulta externa.

    if (!ownership.ownershipVerified) {

        return {
            ownershipVerified: false,
            serviceStatus: null
        };
    }

    const serviceStatus =
        parseServiceStatus(
            acbr.statusServico()
        );

    return {
        ownershipVerified: true,
        serviceStatus
    };
}

// =====================================
// CONFIGURAR DEPENDENCIAS
// =====================================

function configureDependencies(paths) {

    process.env.PATH = [
        ...paths.dependencies,
        process.env.PATH || ""
    ].join(path.delimiter);
}

// =====================================
// EXECUTAR VERIFICACAO
// =====================================

function executeVerification(input) {

    let acbr = null;
    let initialized = false;
    let result;

    let failureCode =
        "FISCAL_WORKER_INPUT_INVALID";

    try {

        validateInput(input);

        // ---------------------------------
        // VALIDAR PLATAFORMA
        // ---------------------------------

        failureCode =
            "FISCAL_WORKER_PLATFORM_INVALID";

        if (
            process.platform !== "win32" ||
            process.arch !== "x64"
        ) {
            fail(failureCode);
        }

        // ---------------------------------
        // VALIDAR INSTALACAO
        // ---------------------------------

        failureCode =
            "FISCAL_WORKER_INSTALLATION_INVALID";

        const paths = getAcbrPaths(ROOT);

        validateAcbrInstallation(paths);

        configureDependencies(paths);

        // ---------------------------------
        // INICIALIZAR ACBR
        // ---------------------------------

        failureCode =
            "FISCAL_WORKER_INITIALIZATION_FAILED";

        const ACBrLibNFeMT = require(
            "@projetoacbr/acbrlib-nfe-node/dist/src"
        ).default;

        const configPath = path.join(
            process.cwd(),
            "acbrlib.ini"
        );

        fs.writeFileSync(
            configPath,

            [
                "[Principal]",
                "LogNivel=0",
                "TipoResposta=0",
                ""
            ].join("\r\n"),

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

        if (acbr.inicializar() !== 0) {
            fail(failureCode);
        }

        initialized = true;

        // ---------------------------------
        // CONFIGURAR HOMOLOGACAO
        // ---------------------------------

        failureCode =
            "FISCAL_WORKER_CONFIGURATION_FAILED";

        applyHomologationConfiguration(
            acbr,
            paths.schemaDirectory
        );

        // ---------------------------------
        // CARREGAR CERTIFICADO
        // ---------------------------------

        failureCode =
            "FISCAL_WORKER_CERTIFICATE_FAILED";

        if (
            acbr.configGravarValor(
                "DFe",
                "DadosPFX",
                input.pfx
            ) !== 0
        ) {
            fail(failureCode);
        }

        if (
            acbr.configGravarValor(
                "DFe",
                "Senha",
                input.password
            ) !== 0
        ) {
            fail(failureCode);
        }

        // Remover referencias do objeto IPC
        // apos configurar a biblioteca.

        input.pfx = null;
        input.password = null;

        // ---------------------------------
        // REVALIDAR AMBIENTE
        // ---------------------------------

        failureCode =
            "FISCAL_WORKER_CONFIGURATION_FAILED";

        if (
            String(
                acbr.configLerValor(
                    "NFe",
                    "Ambiente"
                )
            ).trim() !== "1" ||

            String(
                acbr.configLerValor(
                    "NFe",
                    "ModeloDF"
                )
            ).trim() !== "1" ||

            String(
                acbr.configLerValor(
                    "DFe",
                    "UF"
                )
            ).trim() !== "RJ"
        ) {
            fail(failureCode);
        }

        // ---------------------------------
        // TITULARIDADE E STATUS SEFAZ
        // ---------------------------------

        failureCode =
            "FISCAL_WORKER_VERIFICATION_FAILED";

        const verification =
            inspectAndConsult(
                acbr,
                input
            );

        result = {

            ok: true,

            data: {

                environment: "homologation",

                documentModel: 65,

                emissionEnabled: false,

                ownershipVerified:
                    verification.ownershipVerified,

                serviceStatus:
                    verification.serviceStatus
            }
        };

    } catch {

        // Nao transmitir mensagens nativas,
        // senha, certificado ou stack traces.

        result = {
            ok: false,
            code: failureCode
        };

    } finally {

        if (
            input &&
            typeof input === "object"
        ) {
            input.pfx = null;
            input.password = null;
        }

        if (initialized && acbr) {

            try {

                if (acbr.finalizar() !== 0) {
                    throw new Error();
                }

            } catch {

                result = {
                    ok: false,
                    code:
                        "FISCAL_WORKER_FINALIZATION_FAILED"
                };
            }
        }
    }

    return result;
}

// =====================================
// RECEBER DADOS EXCLUSIVAMENTE VIA IPC
// =====================================

if (require.main === module) {

    if (
        typeof process.send !== "function" ||
        process.argv.length !== 2
    ) {

        process.exitCode = 1;

    } else {

        process.once("message", input => {

            const result =
                executeVerification(input);

            process.send(result, error => {

                if (error) {
                    process.exitCode = 1;
                }

                if (process.connected) {
                    process.disconnect();
                }
            });
        });
    }
}

module.exports = {
    validateInput,
    inspectAndConsult,
    executeVerification
};

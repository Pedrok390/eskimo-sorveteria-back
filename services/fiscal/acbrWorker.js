"use strict";

const fs = require("node:fs");
const path = require("node:path");

const crypto = require("node:crypto");

const {

    HOMOLOGATION,

    getAcbrPaths,

    validateAcbrInstallation,

    applyHomologationConfiguration

} = require("./acbrConfiguration");

// =====================================
// CONFIGURAR DEPENDENCIAS NATIVAS
// =====================================

function configureDependencies(paths) {

    process.env.PATH = [

        ...paths.dependencies,

        process.env.PATH || ""

    ].join(path.delimiter);
}

// =====================================
// EXECUTAR DIAGNOSTICO
// =====================================

function executeHealthCheck(root) {

    let acbr = null;

    let initialized = false;

    let result;

    let failureCode =
        "ACBR_PLATFORM_UNSUPPORTED";

    try {

        // ---------------------------------
        // VALIDAR PLATAFORMA
        // ---------------------------------

        if (

            process.platform !== "win32" ||

            process.arch !== "x64"

        ) {

            throw new Error(failureCode);
        }

        // ---------------------------------
        // VALIDAR INSTALACAO
        // ---------------------------------

        failureCode =
            "ACBR_INSTALLATION_INVALID";

        const paths = getAcbrPaths(root);

        validateAcbrInstallation(paths);

        configureDependencies(paths);

        // ---------------------------------
        // IMPORTAR ACBR
        // ---------------------------------

        failureCode =
            "ACBR_WORKER_INITIALIZATION_FAILED";

        const ACBrLibNFeMT = require(

            "@projetoacbr/acbrlib-nfe-node/dist/src"

        ).default;

        // ---------------------------------
        // CRIAR INI ISOLADO
        // ---------------------------------

        const configPath = path.join(

            process.cwd(),

            "acbrlib.ini"
        );

        fs.writeFileSync(

            configPath,

            "[Principal]\r\n" +

            "LogNivel=0\r\n" +

            "TipoResposta=0\r\n",

            {

                encoding: "ascii",

                flag: "wx"
            }
        );

        // ---------------------------------
        // INICIALIZAR BIBLIOTECA
        // ---------------------------------

        acbr = new ACBrLibNFeMT(

            paths.libraryPath,

            configPath,

            crypto.randomBytes(16)
                .toString("hex")
        );

        if (acbr.inicializar() !== 0) {

            throw new Error(failureCode);
        }

        initialized = true;

        // ---------------------------------
        // APLICAR HOMOLOGACAO
        // ---------------------------------

        failureCode =
            "ACBR_WORKER_CONFIGURATION_FAILED";

        applyHomologationConfiguration(

            acbr,

            paths.schemaDirectory
        );

        // ---------------------------------
        // VALIDAR VERSAO
        // ---------------------------------

        failureCode =
            "ACBR_WORKER_VERSION_INVALID";

        const version =
            String(acbr.versao()).trim();

        if (

            !/^[0-9]+(?:[.][0-9]+){2,4}$/.test(version)

        ) {

            throw new Error(failureCode);
        }

        result = {

            ok: true,

            data: {

                version,

                environment:
                    HOMOLOGATION.environment,

                documentModel:
                    HOMOLOGATION.documentModel,

                qrCodeVersion:
                    HOMOLOGATION.qrCodeVersion,

                emissionEnabled: false
            }
        };

    } catch {

        // Nunca retornar mensagens nativas,
        // configuracoes internas ou stack traces.

        result = {

            ok: false,

            code: failureCode
        };

    } finally {

        if (initialized && acbr) {

            try {

                if (acbr.finalizar() !== 0) {

                    throw new Error();
                }

            } catch {

                result = {

                    ok: false,

                    code:
                        "ACBR_WORKER_FINALIZATION_FAILED"
                };
            }
        }
    }

    return result;
}

// =====================================
// EXECUTAR EXCLUSIVAMENTE COMO WORKER
// =====================================

if (require.main === module) {

    if (

        typeof process.send !== "function" ||

        process.argv.length !== 3

    ) {

        process.exitCode = 1;

    } else {

        const result = executeHealthCheck(

            process.argv[2]
        );

        process.send(result, error => {

            if (error) {

                process.exitCode = 1;
            }

            if (process.connected) {

                process.disconnect();
            }
        });
    }
}

module.exports = {

    executeHealthCheck
};

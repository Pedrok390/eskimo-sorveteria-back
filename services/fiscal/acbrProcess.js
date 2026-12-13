"use strict";

const {

    isFiscalApprovalConfiguration

} = require("../../config/environment");

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const {
    fork
} = require("node:child_process");

const {
    getAcbrPaths
} = require("./acbrConfiguration");

// =====================================
// CONFIGURACOES
// =====================================

const DEFAULT_ROOT =
    "C:\\Eskimo\\Fiscal\\ACBr";

const DEFAULT_TIMEOUT = 45000;

const WORKER_PATH = path.join(
    __dirname,
    "acbrWorker.js"
);

// =====================================
// VARIAVEIS PERMITIDAS NO PROCESSO FILHO
// =====================================

const ALLOWED_ENVIRONMENT = new Set([

    "PATH",
    "SYSTEMROOT",
    "WINDIR",
    "SYSTEMDRIVE",
    "TEMP",
    "TMP",
    "TMPDIR",
    "USERPROFILE",
    "LOCALAPPDATA",
    "APPDATA",
    "PROGRAMDATA",
    "PROGRAMFILES",
    "PROGRAMFILES(X86)",
    "COMMONPROGRAMFILES",
    "LANG",
    "LC_ALL"
]);

// =====================================
// ERROS CONTROLADOS
// =====================================

function createError(code) {

    return Object.assign(

        new Error(code),

        { code }
    );
}

// =====================================
// ISOLAR VARIAVEIS DE AMBIENTE
// =====================================

function buildWorkerEnvironment(
    source = process.env
) {

    const environment = {};

    for (const [key, value] of Object.entries(source)) {

        if (

            ALLOWED_ENVIRONMENT.has(
                key.toUpperCase()
            ) &&

            typeof value === "string"

        ) {

            environment[key] = value;
        }
    }

    environment.NODE_ENV = "development";

    return environment;
}

// =====================================
// EXECUTAR PROCESSO ISOLADO
// =====================================


// =====================================
// AMBIENTE RESTRITO PARA EXECUCAO REAL
// =====================================

function buildFiscalProcessEnvironment(
    temporaryDirectory,
    source = process.env
) {

    if (

        typeof temporaryDirectory !== "string" ||

        !path.isAbsolute(temporaryDirectory)

    ) {

        throw createError(
            "ACBR_WORKER_TEMP_INVALID"
        );
    }

    const environment =
        buildWorkerEnvironment(source);

    let systemRoot = null;

    if (process.platform === "win32") {

        const entry = Object.entries(environment)
            .find(([key]) =>

                key.toUpperCase() === "SYSTEMROOT"
            );

        const value = entry?.[1];

        if (

            typeof value !== "string" ||

            !/^[A-Za-z]:\\/.test(value)

        ) {

            throw createError(
                "ACBR_WORKER_SYSTEM_ROOT_INVALID"
            );
        }

        systemRoot =
            path.win32.normalize(value);

        if (

            !/^[A-Za-z]:\\/.test(systemRoot) ||

            !path.win32.isAbsolute(systemRoot)

        ) {

            throw createError(
                "ACBR_WORKER_SYSTEM_ROOT_INVALID"
            );
        }
    }

    // Remover todas as variantes dos
    // nomes de ambiente do Windows.

    const replaced = new Set([

        "PATH",

        "TEMP",

        "TMP",

        "TMPDIR",

        "SYSTEMROOT",

        "SYSTEMDRIVE",

        "WINDIR"
    ]);

    for (const key of Object.keys(environment)) {

        if (replaced.has(key.toUpperCase())) {

            delete environment[key];
        }
    }

    // Nao reutilizar o PATH principal.

    if (systemRoot) {

        environment.SystemRoot = systemRoot;

        environment.windir = systemRoot;

        environment.SystemDrive =
            systemRoot.slice(0, 2);

        environment.PATH = [

            path.join(systemRoot, "System32"),

            systemRoot

        ].join(path.delimiter);

    } else {

        // Compatibilidade com testes
        // automatizados fora do Windows.

        environment.PATH = "/usr/bin:/bin";
    }

    // Direcionar arquivos temporarios
    // ao diretorio exclusivo da operacao.

    environment.TEMP = temporaryDirectory;

    environment.TMP = temporaryDirectory;

    environment.TMPDIR = temporaryDirectory;

    return environment;
}

async function runIsolatedWorker({

    workerPath,

    args = [],

    input = undefined,

    timeoutMs = DEFAULT_TIMEOUT

}) {

    if (

        !Number.isSafeInteger(timeoutMs) ||

        timeoutMs < 100 ||

        timeoutMs > 120000

    ) {

        throw createError(
            "ACBR_TIMEOUT_INVALID"
        );
    }

    if (

        typeof workerPath !== "string" ||

        !path.isAbsolute(workerPath) ||

        !Array.isArray(args) ||

        !args.every(value =>
            typeof value === "string"
        )

    ) {

        throw createError(
            "ACBR_WORKER_INPUT_INVALID"
        );
    }

    const temporaryDirectory =
        fs.mkdtempSync(

            path.join(
                os.tmpdir(),
                "eskimo-acbr-worker-"
            )
        );

    try {

        return await new Promise(
            (resolve, reject) => {

                let child;

                let timer;

                let response;

                let received = false;

                let failure = null;

                // ---------------------------------
                // REGISTRAR FALHA E INTERROMPER
                // ---------------------------------

                function abort(code) {

                    if (!failure) {

                        failure =
                            createError(code);
                    }

                    if (

                        child &&

                        child.exitCode === null &&

                        child.signalCode === null

                    ) {

                        try {

                            child.kill("SIGKILL");

                        } catch {}
                    }
                }

                // ---------------------------------
                // INICIALIZAR PROCESSO
                // ---------------------------------

                try {

                    child = fork(

                        workerPath,

                        args,

                        {

                            cwd: temporaryDirectory,

                            env: buildFiscalProcessEnvironment(
                                temporaryDirectory
                            ),

                            execPath: process.execPath,

                            execArgv: [],

                            windowsHide: true,

                            stdio: [

                                "ignore",

                                "ignore",

                                "ignore",

                                "ipc"
                            ]
                        }
                    );

                } catch {

                    reject(

                        createError(
                            "ACBR_WORKER_START_FAILED"
                        )
                    );

                    return;
                }

                // ---------------------------------
                // RECEBER RESPOSTA
                // ---------------------------------

                child.on("message", message => {

                    if (received) {

                        abort(
                            "ACBR_WORKER_DUPLICATE_RESPONSE"
                        );

                        return;
                    }

                    received = true;

                    if (

                        !message ||

                        typeof message !== "object" ||

                        Array.isArray(message) ||

                        typeof message.ok !== "boolean"

                    ) {

                        abort(
                            "ACBR_WORKER_RESPONSE_INVALID"
                        );

                        return;
                    }

                    response = message;
                });

                // ---------------------------------
                // TRATAR FALHAS DO PROCESSO
                // ---------------------------------

                child.once("error", () => {

                    abort(
                        "ACBR_WORKER_PROCESS_ERROR"
                    );
                });

                // ---------------------------------
                // FINALIZAR SOMENTE APOS ENCERRAMENTO
                // ---------------------------------

                child.once("close", code => {

                    clearTimeout(timer);

                    if (failure) {

                        reject(failure);

                        return;
                    }

                    if (code !== 0) {

                        reject(

                            createError(
                                "ACBR_WORKER_EXIT_FAILED"
                            )
                        );

                        return;
                    }

                    if (!received) {

                        reject(

                            createError(
                                "ACBR_WORKER_NO_RESPONSE"
                            )
                        );

                        return;
                    }

                    resolve(response);
                });

                // ---------------------------------
                // CONTROLAR TEMPO MAXIMO
                // ---------------------------------

                timer = setTimeout(() => {

                    abort(
                        "ACBR_WORKER_TIMEOUT"
                    );

                }, timeoutMs);

                // Enviar material exclusivamente
                // pelo canal IPC do processo.

                if (input !== undefined) {

                    try {

                        child.send(input, error => {

                            if (error) {

                                abort(
                                    "ACBR_WORKER_IPC_FAILED"
                                );
                            }
                        });

                    } catch {

                        abort(
                            "ACBR_WORKER_IPC_FAILED"
                        );
                    }
                }
            }
        );

    } finally {

        // O diretorio somente e removido apos
        // o encerramento do processo filho.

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

            throw createError(
                "ACBR_WORKER_CLEANUP_FAILED"
            );
        }
    }
}

// =====================================
// VERIFICAR RESPOSTA DO ACBR
// =====================================

function validateHealthResponse(response) {

    const allowedErrors = new Set([

        "ACBR_PLATFORM_UNSUPPORTED",

        "ACBR_INSTALLATION_INVALID",

        "ACBR_WORKER_INITIALIZATION_FAILED",

        "ACBR_WORKER_CONFIGURATION_FAILED",

        "ACBR_WORKER_VERSION_INVALID",

        "ACBR_WORKER_FINALIZATION_FAILED"
    ]);

    if (!response?.ok) {

        throw createError(

            allowedErrors.has(response?.code)

                ? response.code

                : "ACBR_WORKER_FAILED"
        );
    }

    const data = response.data;

    if (

        !data ||

        typeof data.version !== "string" ||

        !/^[0-9]+(?:[.][0-9]+){2,4}$/.test(
            data.version
        ) ||

        data.environment !== "homologation" ||

        data.documentModel !== 65 ||

        data.qrCodeVersion !== 3 ||

        data.emissionEnabled !== false

    ) {

        throw createError(
            "ACBR_WORKER_HEALTH_INVALID"
        );
    }

    // Retornar exclusivamente campos conhecidos.

    return {

        available: true,

        version: data.version,

        environment: "homologation",

        documentModel: 65,

        qrCodeVersion: 3,

        emissionEnabled: false
    };
}

// =====================================
// DIAGNOSTICO ISOLADO DO ACBR
// =====================================

async function runAcbrHealthCheck({

    root = DEFAULT_ROOT

} = {}) {

    if (

        !isFiscalApprovalConfiguration()

    ) {

        throw createError(
            "ACBR_APPROVAL_ENVIRONMENT_REQUIRED"
        );
    }

    const paths = getAcbrPaths(root);

    const response = await runIsolatedWorker({

        workerPath: WORKER_PATH,

        args: [paths.root],

        timeoutMs: DEFAULT_TIMEOUT
    });

    return validateHealthResponse(response);
}

module.exports = {

    buildFiscalProcessEnvironment,

    buildWorkerEnvironment,

    runIsolatedWorker,

    validateHealthResponse,

    runAcbrHealthCheck
};

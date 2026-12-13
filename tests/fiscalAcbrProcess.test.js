"use strict";

const test = require("node:test");

const assert = require("node:assert/strict");

const fs = require("node:fs");

const path = require("node:path");

const os = require("node:os");

const {

    buildWorkerEnvironment,

    runIsolatedWorker,

    validateHealthResponse,

    runAcbrHealthCheck

} = require("../services/fiscal/acbrProcess");

// =====================================
// SIMULAR PROCESSO FILHO
// =====================================

async function withFixture(source, callback) {

    const directory = fs.mkdtempSync(

        path.join(
            os.tmpdir(),
            "eskimo-worker-test-"
        )
    );

    const filename = path.join(

        directory,

        "fixture.js"
    );

    try {

        fs.writeFileSync(

            filename,

            source,

            "utf8"
        );

        return await callback(filename);

    } finally {

        fs.rmSync(

            directory,

            {

                recursive: true,

                force: true
            }
        );
    }
}

// =====================================
// ISOLAMENTO DE VARIAVEIS
// =====================================

test("Worker nao recebe credenciais", () => {

    const environment =
        buildWorkerEnvironment({

            PATH: "test-path",

            SYSTEMROOT: "test-system",

            MONGODB_URI: "secret",

            JWT_SECRET: "secret",

            FISCAL_CERTIFICATE_KEY: "secret",

            MERCADO_PAGO_ACCESS_TOKEN: "secret",

            NODE_OPTIONS: "secret",

            NODE_ENV: "production"
        });

    assert.equal(
        environment.PATH,
        "test-path"
    );

    assert.equal(
        environment.SYSTEMROOT,
        "test-system"
    );

    assert.equal(
        environment.NODE_ENV,
        "development"
    );

    for (const name of [

        "MONGODB_URI",

        "JWT_SECRET",

        "FISCAL_CERTIFICATE_KEY",

        "MERCADO_PAGO_ACCESS_TOKEN",

        "NODE_OPTIONS"

    ]) {

        assert.equal(

            Object.hasOwn(environment, name),

            false
        );
    }
});

// =====================================
// VALIDAR COMUNICACAO IPC
// =====================================

test("Processo isolado retorna resposta", async () => {

    await withFixture(

        'process.send({ ok: true, data: { pid: process.pid } });',

        async workerPath => {

            const response =
                await runIsolatedWorker({

                    workerPath
                });

            assert.equal(
                response.ok,
                true
            );

            assert.notEqual(

                response.data.pid,

                process.pid
            );
        }
    );
});

// =====================================
// VALIDAR DIRETORIO TEMPORARIO
// =====================================

test("Diretorio temporario removido", async () => {

    await withFixture(

        'process.send({ ok: true, data: { cwd: process.cwd() } });',

        async workerPath => {

            const originalDirectory =
                process.cwd();

            const response =
                await runIsolatedWorker({

                    workerPath
                });

            assert.equal(

                fs.existsSync(
                    response.data.cwd
                ),

                false
            );

            assert.equal(

                process.cwd(),

                originalDirectory
            );
        }
    );
});

// =====================================
// VALIDAR TIMEOUT
// =====================================

test("Worker interrompido por timeout", async () => {

    await withFixture(

        'setInterval(() => {}, 1000);',

        async workerPath => {

            await assert.rejects(

                runIsolatedWorker({

                    workerPath,

                    timeoutMs: 500
                }),

                { code: "ACBR_WORKER_TIMEOUT" }
            );
        }
    );
});

// =====================================
// VALIDAR ENCERRAMENTO INESPERADO
// =====================================

test("Falha do processo filho controlada", async () => {

    await withFixture(

        'process.exit(7);',

        async workerPath => {

            await assert.rejects(

                runIsolatedWorker({

                    workerPath
                }),

                {
                    code:
                        "ACBR_WORKER_EXIT_FAILED"
                }
            );
        }
    );
});

// =====================================
// VALIDAR AUSENCIA DE RESPOSTA
// =====================================

test("Worker sem resposta rejeitado", async () => {

    await withFixture(

        'process.exit(0);',

        async workerPath => {

            await assert.rejects(

                runIsolatedWorker({

                    workerPath
                }),

                {
                    code:
                        "ACBR_WORKER_NO_RESPONSE"
                }
            );
        }
    );
});

// =====================================
// VALIDAR RESPOSTA INVALIDA
// =====================================

test("Resposta invalida rejeitada", async () => {

    await withFixture(

        'process.send({ unexpected: true });',

        async workerPath => {

            await assert.rejects(

                runIsolatedWorker({

                    workerPath
                }),

                {
                    code:
                        "ACBR_WORKER_RESPONSE_INVALID"
                }
            );
        }
    );
});

// =====================================
// VALIDAR RESPOSTA DUPLICADA
// =====================================

test("Resposta duplicada rejeitada", async () => {

    await withFixture(

        'process.send({ ok: true }); process.send({ ok: true });',

        async workerPath => {

            await assert.rejects(

                runIsolatedWorker({

                    workerPath
                }),

                {
                    code:
                        "ACBR_WORKER_DUPLICATE_RESPONSE"
                }
            );
        }
    );
});

// =====================================
// VALIDAR CONTRATO DE RESPOSTA
// =====================================

function validResponse() {

    return {

        ok: true,

        data: {

            version: "1.5.1.507",

            environment: "homologation",

            documentModel: 65,

            qrCodeVersion: 3,

            emissionEnabled: false
        }
    };
}

test("Diagnostico fiscal valido", () => {

    const result = validateHealthResponse(

        validResponse()
    );

    assert.equal(result.available, true);

    assert.equal(result.emissionEnabled, false);
});

test("Resposta de producao bloqueada", () => {

    const response = validResponse();

    response.data.environment = "production";

    assert.throws(

        () => validateHealthResponse(response),

        {
            code: "ACBR_WORKER_HEALTH_INVALID"
        }
    );
});

test("Emissao habilitada bloqueada", () => {

    const response = validResponse();

    response.data.emissionEnabled = true;

    assert.throws(

        () => validateHealthResponse(response),

        {
            code: "ACBR_WORKER_HEALTH_INVALID"
        }
    );
});

test("Campos adicionais nao sao expostos", () => {

    const response = validResponse();

    response.data.password = "secret";

    response.data.certificate = "secret";

    const result = validateHealthResponse(
        response
    );

    assert.equal(result.password, undefined);

    assert.equal(result.certificate, undefined);
});

test("Erro desconhecido nao e propagado", () => {

    assert.throws(

        () => validateHealthResponse({

            ok: false,

            code: "SECRET_INTERNAL_ERROR"
        }),

        { code: "ACBR_WORKER_FAILED" }
    );
});

test("Diagnostico bloqueado em producao", async () => {

    const previous = process.env.NODE_ENV;

    try {

        process.env.NODE_ENV = "production";

        await assert.rejects(

            runAcbrHealthCheck(),

            {
                code:
                    "ACBR_APPROVAL_ENVIRONMENT_REQUIRED"
            }
        );

    } finally {

        if (previous === undefined) {

            delete process.env.NODE_ENV;

        } else {

            process.env.NODE_ENV = previous;
        }
    }
});

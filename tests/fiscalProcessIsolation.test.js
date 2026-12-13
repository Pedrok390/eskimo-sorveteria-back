"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const {

    buildFiscalProcessEnvironment,

    runIsolatedWorker

} = require(
    "../services/fiscal/acbrProcess"
);

// =====================================
// VARIAVEIS FICTICIAS
// =====================================

function fixture() {

    return {

        SystemRoot:
            process.env.SystemRoot ||
            "C:\\Windows",

        Path:
            "UNTRUSTED_PATH_MARKER",

        TEMP:
            "UNTRUSTED_TEMP_MARKER",

        TMP:
            "UNTRUSTED_TMP_MARKER",

        JWT_SECRET:
            "SECRET_JWT_MARKER",

        FISCAL_CERTIFICATE_KEY:
            "SECRET_CERTIFICATE_MARKER",

        NODE_OPTIONS:
            "UNTRUSTED_NODE_OPTIONS",

        NODE_PATH:
            "UNTRUSTED_NODE_PATH"
    };
}

// =====================================
// PATH RESTRITO
// =====================================

test("PATH principal nao e herdado pelo processo fiscal", () => {

    const temporaryDirectory =
        path.resolve("temporary-fiscal-test");

    const environment =
        buildFiscalProcessEnvironment(

            temporaryDirectory,

            fixture()
        );

    const keys = Object.keys(environment)
        .filter(key =>

            key.toUpperCase() === "PATH"
        );

    assert.equal(keys.length, 1);

    assert.ok(

        !environment.PATH.includes(
            "UNTRUSTED_PATH_MARKER"
        )
    );

    if (process.platform === "win32") {

        assert.equal(

            environment.PATH,

            [

                path.join(
                    environment.SystemRoot,
                    "System32"
                ),

                environment.SystemRoot

            ].join(path.delimiter)
        );
    }
});

// =====================================
// TEMPORARIOS EXCLUSIVOS
// =====================================

test("TEMP TMP e TMPDIR utilizam diretorio exclusivo", () => {

    const temporaryDirectory =
        path.resolve("temporary-fiscal-test");

    const environment =
        buildFiscalProcessEnvironment(

            temporaryDirectory,

            fixture()
        );

    for (const name of [

        "TEMP",

        "TMP",

        "TMPDIR"

    ]) {

        assert.equal(

            environment[name],

            temporaryDirectory
        );
    }
});

// =====================================
// CREDENCIAIS BLOQUEADAS
// =====================================

test("Ambiente restrito nao incorpora credenciais ou opcoes Node", () => {

    const source = fixture();

    const before = { ...source };

    const environment =
        buildFiscalProcessEnvironment(

            path.resolve("temporary-fiscal-test"),

            source
        );

    const serialized =
        JSON.stringify(environment);

    assert.ok(!serialized.includes("SECRET_"));

    assert.ok(!serialized.includes("UNTRUSTED_"));

    assert.deepEqual(source, before);
});

// =====================================
// CAMINHO INVALIDO
// =====================================

test("Diretorio temporario relativo rejeitado", () => {

    assert.throws(

        () => buildFiscalProcessEnvironment(

            "relative-directory",

            fixture()
        ),

        {
            code: "ACBR_WORKER_TEMP_INVALID"
        }
    );
});

// =====================================
// TESTE REAL DE SUBPROCESSO
// =====================================

test("Subprocesso real recebe ambiente e temporarios isolados", async () => {

    const fixtureDirectory =
        fs.mkdtempSync(

            path.join(

                os.tmpdir(),

                "eskimo-isolation-test-"
            )
        );

    const filename =
        path.join(

            fixtureDirectory,

            "worker.js"
        );

    const originalSecret =
        process.env.JWT_SECRET;

    let workerDirectory;

    try {

        process.env.JWT_SECRET =
            "SECRET_ISOLATION_PROBE";

        fs.writeFileSync(

            filename,

            [
                '"use strict";',

                'const fs = require("node:fs");',

                'const path = require("node:path");',

                'const directory = process.cwd();',

                'fs.writeFileSync(path.join(directory, "probe.tmp"), "TEST");',

                'process.send({',

                '    ok: true,',

                '    data: {',

                '        directory,',

                '        tempMatches: process.env.TEMP === directory,',

                '        tmpMatches: process.env.TMP === directory,',

                '        secretPresent: process.env.JWT_SECRET !== undefined,',

                '        execArgvEmpty: process.execArgv.length === 0',

                '    }',

                '}, error => {',

                '    if (error) process.exitCode = 1;',

                '    process.disconnect();',

                '});'

            ].join("\n"),

            "utf8"
        );

        const result =
            await runIsolatedWorker({

                workerPath: filename,

                timeoutMs: 5000
            });

        workerDirectory =
            result.data.directory;

        assert.equal(result.ok, true);

        assert.equal(result.data.tempMatches, true);

        assert.equal(result.data.tmpMatches, true);

        assert.equal(result.data.secretPresent, false);

        assert.equal(result.data.execArgvEmpty, true);

        assert.equal(

            fs.existsSync(workerDirectory),

            false
        );

    } finally {

        if (originalSecret === undefined) {

            delete process.env.JWT_SECRET;

        } else {

            process.env.JWT_SECRET =
                originalSecret;
        }

        fs.rmSync(

            fixtureDirectory,

            {
                recursive: true,
                force: true
            }
        );
    }
});

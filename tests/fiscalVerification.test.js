"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const {
    runIsolatedWorker
} = require("../services/fiscal/acbrProcess");

const {
    validateInput,
    inspectAndConsult
} = require(
    "../services/fiscal/fiscalVerificationWorker"
);

const {
    createFiscalVerification,
    validateVerificationResponse
} = require(
    "../services/fiscal/fiscalVerification"
);

// =====================================
// DADOS FICTICIOS
// =====================================

const STORE_ID = "aaaaaaaaaaaaaaaaaaaaaaaa";

const CNPJ = "11222333000181";

const SERIAL = "AABB1234";

function input() {

    return {

        pfx: Buffer.from(
            "CERTIFICADO FICTICIO"
        ).toString("base64"),

        password: "SENHA FICTICIA",

        serialNumber: SERIAL,

        issuerCnpj: CNPJ
    };
}

function response() {

    return {

        ok: true,

        data: {

            environment: "homologation",

            documentModel: 65,

            emissionEnabled: false,

            ownershipVerified: true,

            serviceStatus: {

                cStat: 107,

                tpAmb: 2,

                cUF: 33,

                environment: "homologation",

                operational: true
            }
        }
    };
}

async function certificateAccess(
    storeId,
    operation
) {

    assert.equal(storeId, STORE_ID);

    const material = {

        pfx: Buffer.from("PFX FICTICIO"),

        password: "SENHA FICTICIA",

        serialNumber: SERIAL,

        issuerCnpj: CNPJ
    };

    try {

        return await operation(material);

    } finally {

        material.pfx.fill(0);

        material.password = null;
    }
}

// =====================================
// VALIDACAO DO MATERIAL IPC
// =====================================

test("Material IPC valido", () => {

    assert.equal(
        validateInput(input()),
        true
    );
});

test("PFX invalido rejeitado", () => {

    const material = input();

    material.pfx = "%%%";

    assert.throws(
        () => validateInput(material),
        { code: "FISCAL_WORKER_INPUT_INVALID" }
    );
});

test("Parametros adicionais rejeitados", () => {

    const material = input();

    material.environment = "production";

    assert.throws(
        () => validateInput(material),
        { code: "FISCAL_WORKER_INPUT_INVALID" }
    );
});

// =====================================
// TITULARIDADE
// =====================================

test("Titularidade valida consulta SEFAZ", () => {

    let calls = 0;

    const acbr = {

        obterCertificados() {

            return SERIAL +
                "|EMPRESA|" +
                CNPJ +
                "|31/12/2099|AC";
        },

        statusServico() {

            calls++;

            return "CStat=107\nTpAmb=2\nCUF=33";
        }
    };

    const result =
        inspectAndConsult(acbr, input());

    assert.equal(
        result.ownershipVerified,
        true
    );

    assert.equal(
        result.serviceStatus.operational,
        true
    );

    assert.equal(calls, 1);
});

test("Titularidade divergente impede consulta", () => {

    let calls = 0;

    const acbr = {

        obterCertificados() {

            return SERIAL +
                "|OUTRA EMPRESA|" +
                "11444777000161" +
                "|31/12/2099|AC";
        },

        statusServico() {
            calls++;
        }
    };

    const result =
        inspectAndConsult(acbr, input());

    assert.equal(
        result.ownershipVerified,
        false
    );

    assert.equal(
        result.serviceStatus,
        null
    );

    assert.equal(calls, 0);
});

// =====================================
// CONTRATO DE RESPOSTA
// =====================================

test("Verificacao valida aprovada", () => {

    const result =
        validateVerificationResponse(
            response()
        );

    assert.equal(
        result.ownershipVerified,
        true
    );

    assert.equal(
        result.serviceOperational,
        true
    );

    assert.equal(
        result.emissionEnabled,
        false
    );
});

test("SEFAZ indisponivel nao aprovada", () => {

    const value = response();

    value.data.serviceStatus.cStat = 108;

    value.data.serviceStatus.operational = false;

    const result =
        validateVerificationResponse(value);

    assert.equal(
        result.serviceOperational,
        false
    );
});

test("Resposta de producao bloqueada", () => {

    const value = response();

    value.data.serviceStatus.tpAmb = 1;

    assert.throws(

        () => validateVerificationResponse(
            value
        ),

        {
            code:
                "FISCAL_VERIFICATION_RESPONSE_INVALID"
        }
    );
});

test("Emissao habilitada bloqueada", () => {

    const value = response();

    value.data.emissionEnabled = true;

    assert.throws(

        () => validateVerificationResponse(
            value
        ),

        {
            code:
                "FISCAL_VERIFICATION_RESPONSE_INVALID"
        }
    );
});

test("Campos confidenciais nao retornados", () => {

    const value = response();

    value.data.password = "SECRET";

    value.data.serviceStatus.pfx = "SECRET";

    const result =
        validateVerificationResponse(value);

    assert.equal(result.password, undefined);

    assert.equal(
        result.serviceStatus.pfx,
        undefined
    );
});

// =====================================
// SERVICO INTEGRADO
// =====================================

test("Servico limpa referencias do IPC", async () => {

    let capturedInput;

    const verify = createFiscalVerification({
        ...chainDependencies(),

        certificateAccess,

        async workerRunner(options) {

            capturedInput = options.input;

            assert.equal(
                options.args,
                undefined
            );

            assert.equal(
                capturedInput.password,
                "SENHA FICTICIA"
            );

            return response();
        }
    });

    const result = await verify(STORE_ID);

    assert.equal(
        result.serviceOperational,
        true
    );

    assert.equal(capturedInput.pfx, null);

    assert.equal(capturedInput.password, null);
});

test("Concorrencia fiscal bloqueada", async () => {

    let release;

    const pending = new Promise(resolve => {
        release = resolve;
    });

    const verify = createFiscalVerification({
        ...chainDependencies(),

        certificateAccess,

        async workerRunner() {

            await pending;

            return response();
        }
    });

    const first = verify(STORE_ID);

    try {

        await assert.rejects(

            verify(STORE_ID),

            { code: "FISCAL_VERIFICATION_BUSY" }
        );

    } finally {

        release();

        await first;
    }

    const result = await verify(STORE_ID);

    assert.equal(
        result.serviceOperational,
        true
    );
});

test("Falha libera controle de concorrencia", async () => {

    let calls = 0;

    const verify = createFiscalVerification({
        ...chainDependencies(),

        certificateAccess,

        async workerRunner() {

            calls++;

            if (calls === 1) {

                throw Object.assign(
                    new Error("SECRET"),
                    { code: "ACBR_WORKER_TIMEOUT" }
                );
            }

            return response();
        }
    });

    await assert.rejects(

        verify(STORE_ID),

        { code: "ACBR_WORKER_TIMEOUT" }
    );

    const result = await verify(STORE_ID);

    assert.equal(
        result.serviceOperational,
        true
    );
});

// =====================================
// TESTAR TRANSFERENCIA IPC REAL
// =====================================

test("Dados transmitidos exclusivamente por IPC", async () => {

    const directory = fs.mkdtempSync(

        path.join(
            os.tmpdir(),
            "eskimo-fiscal-ipc-test-"
        )
    );

    const filename = path.join(
        directory,
        "worker.js"
    );

    try {

        fs.writeFileSync(

            filename,

            [
                'process.once("message", input => {',

                'process.send({',

                'ok: true,',

                'data: {',

                'received: input.secret === "TEST_SECRET",',

                'inArgs: process.argv.includes("TEST_SECRET"),',

                'inEnv: Object.values(process.env).includes("TEST_SECRET")',

                '}',

                '}, () => process.disconnect());',

                '});'
            ].join("\n")
        );

        const result = await runIsolatedWorker({

            workerPath: filename,

            input: {
                secret: "TEST_SECRET"
            },

            timeoutMs: 5000
        });

        assert.deepEqual(

            result.data,

            {
                received: true,
                inArgs: false,
                inEnv: false
            }
        );

    } finally {

        fs.rmSync(directory, {
            recursive: true,
            force: true
        });
    }
});


// =====================================
// SEGURANCA DA CADEIA DE CERTIFICACAO
// =====================================

function chainResult(changes = {}) {

    return {

        chainVerified: true,

        revocationVerified: true,

        officialRootMatched: true,

        rootVersion: "v5",

        rootFingerprint256:
            "CAA53FC6091C6951887C976E378F6EF89AA6377C55D97B6475422B71ED7E9B17",

        chainElements: 4,

        revocationMode: "Online",

        emissionEnabled: false,

        ...changes
    };
}

function chainDependencies(changes = {}) {

    return {

        publicCertificateExtractor() {

            return Buffer.from(
                "CERTIFICADO PUBLICO FICTICIO"
            );
        },

        async chainVerifier() {

            return chainResult();
        },

        ...changes
    };
}

// =====================================
// ORDEM OBRIGATORIA
// =====================================

test("Cadeia validada antes do ACBr", async () => {

    const events = [];

    const verify = createFiscalVerification({

        certificateAccess,

        ...chainDependencies({

            publicCertificateExtractor(material) {

                events.push("extract");

                assert.ok(
                    Buffer.isBuffer(material.pfx)
                );

                return Buffer.from("PUBLIC");
            },

            async chainVerifier(publicCertificate) {

                events.push("chain");

                assert.equal(
                    publicCertificate.toString(),
                    "PUBLIC"
                );

                return chainResult();
            }
        }),

        async workerRunner() {

            events.push("acbr");

            return response();
        }
    });

    const result = await verify(STORE_ID);

    assert.deepEqual(

        events,

        ["extract", "chain", "acbr"]
    );

    assert.equal(

        result.securityEvidence.policyVersion,

        1
    );

    assert.equal(

        result.securityEvidence.chainVerified,

        true
    );

    assert.equal(

        result.securityEvidence.revocationVerified,

        true
    );

    assert.equal(

        result.securityEvidence.officialRootMatched,

        true
    );

    assert.equal(

        result.securityEvidence.rootVersion,

        "v5"
    );

    assert.ok(

        Number.isFinite(

            Date.parse(
                result.securityEvidence.checkedAt
            )
        )
    );

    assert.ok(

        !Object.hasOwn(
            result.securityEvidence,
            "password"
        )
    );

    assert.ok(

        !Object.hasOwn(
            result.securityEvidence,
            "pfx"
        )
    );

    assert.equal(

        result.serviceOperational,

        true
    );

    assert.equal(

        result.emissionEnabled,

        false
    );
});

// =====================================
// REVOGACAO BLOQUEIA ACBr
// =====================================

test("Revogacao impede consulta SEFAZ", async () => {

    let calls = 0;

    let attempts = 0;

    const verify = createFiscalVerification({

        certificateAccess,

        ...chainDependencies({

            async chainVerifier() {

                attempts++;

                if (attempts === 1) {

                    throw Object.assign(

                        new Error("Certificado revogado"),

                        {
                            code: "FISCAL_CHAIN_REVOKED"
                        }
                    );
                }

                return chainResult();
            }
        }),

        async workerRunner() {

            calls++;

            return response();
        }
    });

    await assert.rejects(

        verify(STORE_ID),

        {
            code: "FISCAL_CHAIN_REVOKED"
        }
    );

    assert.equal(calls, 0);

    // A falha deve liberar o bloqueio
    // para uma nova verificacao.

    const result = await verify(STORE_ID);

    assert.equal(calls, 1);

    assert.equal(

        result.serviceOperational,

        true
    );
});

// =====================================
// RESULTADOS INCONSISTENTES
// =====================================

test("Aprovacao de seguranca inconsistente bloqueada", async () => {

    for (const changes of [

        { chainVerified: false },

        { revocationVerified: false },

        { officialRootMatched: false },

        { rootVersion: "v12" },

        { rootFingerprint256: "F".repeat(64) },

        { revocationMode: "Offline" },

        { emissionEnabled: true }

    ]) {

        let calls = 0;

        const verify = createFiscalVerification({

            certificateAccess,

            ...chainDependencies({

                async chainVerifier() {

                    return chainResult(changes);
                }
            }),

            async workerRunner() {

                calls++;

                return response();
            }
        });

        await assert.rejects(

            verify(STORE_ID),

            {
                code: "FISCAL_CHAIN_APPROVAL_INVALID"
            }
        );

        assert.equal(calls, 0);
    }
});

// =====================================
// CONCORRENCIA DURANTE VALIDACAO
// =====================================

test("Concorrencia bloqueada durante validacao da cadeia", async () => {

    let enter;

    let release;

    const entered = new Promise(resolve => {

        enter = resolve;
    });

    const pending = new Promise(resolve => {

        release = resolve;
    });

    let calls = 0;

    const verify = createFiscalVerification({

        certificateAccess,

        ...chainDependencies({

            async chainVerifier() {

                enter();

                await pending;

                return chainResult();
            }
        }),

        async workerRunner() {

            calls++;

            return response();
        }
    });

    const first = verify(STORE_ID);

    try {

        await entered;

        assert.equal(calls, 0);

        await assert.rejects(

            verify(STORE_ID),

            {
                code: "FISCAL_VERIFICATION_BUSY"
            }
        );

    } finally {

        release();

        await first;
    }

    assert.equal(calls, 1);
});

// =====================================
// FALHA DE EXTRACAO
// =====================================

test("Certificado publico invalido impede verificacao", async () => {

    let chainCalls = 0;

    let workerCalls = 0;

    const verify = createFiscalVerification({

        certificateAccess,

        ...chainDependencies({

            publicCertificateExtractor() {

                return Buffer.alloc(0);
            },

            async chainVerifier() {

                chainCalls++;

                return chainResult();
            }
        }),

        async workerRunner() {

            workerCalls++;

            return response();
        }
    });

    await assert.rejects(

        verify(STORE_ID),

        {
            code: "FISCAL_PUBLIC_CERTIFICATE_INVALID"
        }
    );

    assert.equal(chainCalls, 0);

    assert.equal(workerCalls, 0);
});

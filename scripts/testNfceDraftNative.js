"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const {

    buildOfflineNfceDraft

} = require("../services/fiscal/nfceDraft");

const {

    createDraftAdapter

} = require("../services/fiscal/acbrDraftAdapter");

const {

    getAcbrPaths,

    validateAcbrInstallation,

    applyHomologationConfiguration

} = require("../services/fiscal/acbrConfiguration");

const {

    runIsolatedWorker

} = require("../services/fiscal/acbrProcess");

const {

    isFiscalApprovalConfiguration

} = require("../config/environment");

const ROOT = "C:\\Eskimo\\Fiscal\\ACBr";

// =====================================
// RASCUNHO FICTICIO
// =====================================

function buildFixture() {

    return buildOfflineNfceDraft({

        environment: "homologation",

        offlineTest: true,

        issuer: {

            legalName: "EMITENTE FICTICIO DE TESTE",

            cnpj: "11222333000181",

            stateRegistration: "12345678",

            taxRegime: 1,

            address: {

                street: "RUA DE TESTE",

                number: "100",

                neighborhood: "BAIRRO DE TESTE",

                city: "RIO DE JANEIRO",

                cityCode: "3304557",

                state: "RJ",

                zipCode: "20000000"
            }
        },

        product: {

            code: "PRODUTO-TESTE-001",

            gtin: "SEM GTIN"
        },

        profile: {

            ncm: "21050010",

            cest: "",

            cfop: "5102",

            csosn: "102",

            origin: "0",

            pisCst: "07",

            cofinsCst: "07",

            pisRate: "0",

            cofinsRate: "0",

            unit: "UN",

            ibsCbsCst: "",

            ibsCbsClass: ""
        },

        issuedAt: "2026-12-13T10:30:00-03:00",

        series: 1,

        number: 1,

        numericCode: "12345678",

        quantity: 2,

        unitPriceCents: 125
    });
}

// =====================================
// DIAGNOSTICO NATIVO ISOLADO
// =====================================

function executeNative() {

    let acbr;

    let adapter;

    let initialized = false;

    let phase = "platform";

    let result;

    try {

        assert.equal(process.platform, "win32");

        assert.equal(process.arch, "x64");

        phase = "installation";

        const paths = getAcbrPaths(ROOT);

        validateAcbrInstallation(paths);

        process.env.PATH = [

            ...paths.dependencies,

            process.env.PATH || ""

        ].join(path.delimiter);

        phase = "initialization";

        const ACBrLibNFeMT = require(

            "@projetoacbr/acbrlib-nfe-node/dist/src"

        ).default;

        const configPath = path.join(

            process.cwd(),

            "acbrlib.ini"
        );

        fs.writeFileSync(

            configPath,

            "[Principal]\r\nLogNivel=0\r\nTipoResposta=0\r\n",

            {

                encoding: "ascii",

                flag: "wx"
            }
        );

        acbr = new ACBrLibNFeMT(

            paths.libraryPath,

            configPath,

            crypto.randomBytes(16).toString("hex")
        );

        assert.equal(acbr.inicializar(), 0);

        initialized = true;

        phase = "configuration";

        applyHomologationConfiguration(

            acbr,

            paths.schemaDirectory
        );

        phase = "adapter";

        adapter = createDraftAdapter(acbr);

        const draft = buildFixture();

        phase = "load";

        adapter.load(draft);

        phase = "export";

        const exported = adapter.exportDraft(

            process.cwd()
        );

        phase = "compare";

        assert.ok(

            exported.includes(

                'Id="NFe' + draft.accessKey + '"'
            )
        );

        assert.match(

            exported,

            /<tpAmb>2<\/tpAmb>/
        );

        assert.match(

            exported,

            /<mod>65<\/mod>/
        );

        assert.match(

            exported,

            /<vNF>2\.50<\/vNF>/
        );

        assert.match(

            exported,

            /<vPag>2\.50<\/vPag>/
        );

        assert.doesNotMatch(

            exported,

            /<(?:\w+:)?(?:Signature|protNFe|nfeProc)\b/
        );

        result = {

            ok: true,

            data: {

                nativeLoaded: true,

                nativeExported: true,

                accessKeyPreserved: true,

                totalPreserved: true,

                paymentPreserved: true,

                originalBytes:

                    Buffer.byteLength(
                        draft.xml,
                        "utf8"
                    ),

                exportedBytes:

                    Buffer.byteLength(
                        exported,
                        "utf8"
                    ),

                environment: "homologation",

                documentModel: 65,

                signed: false,

                schemaValidated: false,

                authorized: false,

                emissionEnabled: false
            }
        };

    } catch (error) {

        result = {

            ok: false,

            phase,

            code: error.code || error.name
        };

    } finally {

        if (initialized && acbr) {

            let cleanupFailed = false;

            try {

                adapter?.clear();

            } catch {

                cleanupFailed = true;
            }

            try {

                if (acbr.finalizar() !== 0) {

                    cleanupFailed = true;
                }

            } catch {

                cleanupFailed = true;
            }

            if (cleanupFailed) {

                result = {

                    ok: false,

                    phase: "cleanup",

                    code: "NFCE_NATIVE_CLEANUP_FAILED"
                };
            }
        }
    }

    return result;
}

// =====================================
// PROCESSO PRINCIPAL
// =====================================

async function main() {

    require("dotenv").config({

        quiet: true
    });

    assert.equal(

        isFiscalApprovalConfiguration(),

        true,

        "Ambiente fiscal de aprovacao obrigatorio"
    );

    const startedAt = Date.now();

    const result = await runIsolatedWorker({

        workerPath: __filename,

        timeoutMs: 45000
    });

    if (result.ok !== true) {

        console.error(

            "FASE:",

            result.phase
        );

        console.error(

            "CODIGO:",

            result.code
        );

        process.exitCode = 1;

        return;
    }

    assert.equal(result.data.nativeLoaded, true);

    assert.equal(result.data.nativeExported, true);

    assert.equal(result.data.accessKeyPreserved, true);

    assert.equal(result.data.totalPreserved, true);

    assert.equal(result.data.paymentPreserved, true);

    assert.equal(result.data.environment, "homologation");

    assert.equal(result.data.documentModel, 65);

    assert.equal(result.data.signed, false);

    assert.equal(result.data.schemaValidated, false);

    assert.equal(result.data.authorized, false);

    assert.equal(result.data.emissionEnabled, false);

    console.log(

        JSON.stringify(result.data, null, 2)
    );

    console.log(

        "Tempo total (ms):",

        Date.now() - startedAt
    );

    console.log("\n[OK] XML carregado pelo ACBr");

    console.log("[OK] XML recuperado pelo ACBr");

    console.log("[OK] Dados essenciais preservados");

    console.log("[OK] Processo isolado finalizado");

    console.log("Banco acessado: NAO");

    console.log("PFX da empresa acessado: NAO");

    console.log("SEFAZ consultada: NAO");

    console.log("Nota fiscal emitida: NAO");

    console.log("\nDIAGNOSTICO NATIVO NFC-E APROVADO");
}

// =====================================
// SELECIONAR PROCESSO
// =====================================

if (typeof process.send === "function") {

    const result = executeNative();

    process.send(result, error => {

        if (error) {

            process.exitCode = 1;
        }

        if (process.connected) {

            process.disconnect();
        }
    });

} else {

    main().catch(error => {

        console.error(

            "FALHA:",

            error.code || error.name
        );

        process.exitCode = 1;
    });
}

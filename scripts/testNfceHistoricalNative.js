"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const {
    execFileSync
} = require("node:child_process");

const {
    X509Certificate
} = require("node:crypto");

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


function fail(code) {

    throw Object.assign(
        new Error(code),
        { code }
    );
}

// =====================================
// LOCALIZAR OPENSSL DO GIT
// =====================================

function findOpenSSL() {

    const roots = [

        process.env.ProgramFiles,

        process.env["ProgramFiles(x86)"],

        process.env.LOCALAPPDATA

    ].filter(Boolean);

    const candidates = [];

    for (const root of roots) {

        for (const directory of [

            path.join(root, "Git"),

            path.join(root, "Programs", "Git")

        ]) {

            candidates.push(

                path.join(
                    directory,
                    "usr",
                    "bin",
                    "openssl.exe"
                ),

                path.join(
                    directory,
                    "mingw64",
                    "bin",
                    "openssl.exe"
                )
            );
        }
    }

    const executable =
        candidates.find(filename =>
            fs.existsSync(filename)
        );

    if (!executable) {

        fail("NFCE_TEST_OPENSSL_NOT_FOUND");
    }

    return executable;
}

// =====================================
// GERAR CERTIFICADO AUTOSSINADO
// =====================================

function createSyntheticCertificate() {

    const openssl = findOpenSSL();

    const directory = process.cwd();

    const keyPath =
        path.join(directory, "synthetic-key.pem");

    const certificatePath =
        path.join(directory, "synthetic-cert.pem");

    const pfxPath =
        path.join(directory, "synthetic-cert.pfx");

    const configPath =
        path.join(directory, "synthetic-openssl.cnf");

    // Senha exclusivamente ficticia.
    // Nunca utilizar credenciais reais aqui.

    const password =
        "ESKIMO_OFFLINE_SYNTHETIC_TEST";

    function run(args) {

        execFileSync(

            openssl,

            args,

            {

                cwd: directory,

                windowsHide: true,

                timeout: 15000,

                stdio: "ignore",

                shell: false
            }
        );
    }

    let pfx;

    try {

        fs.writeFileSync(

            configPath,

            [

                "[req]",

                "prompt = no",

                "distinguished_name = dn",

                "[dn]",

                "C = BR",

                "O = CERTIFICADO FICTICIO",

                "CN = EMITENTE FICTICIO:11222333000181",

                "[extensions]",

                "basicConstraints = critical,CA:FALSE",

                "keyUsage = critical,digitalSignature,nonRepudiation",

                "subjectKeyIdentifier = hash",

                ""

            ].join("\n"),

            {

                encoding: "ascii",

                flag: "wx"
            }
        );

        run([

            "req",

            "-new",

            "-x509",

            "-newkey", "rsa:2048",

            "-nodes",

            "-sha256",

            "-days", "2",

            "-config", configPath,

            "-extensions", "extensions",

            "-keyout", keyPath,

            "-out", certificatePath
        ]);

        // Compatibilidade com OpenSSL 1.1.1
        // utilizado pela biblioteca ACBr atual.

        run([

            "pkcs12",

            "-export",

            "-inkey", keyPath,

            "-in", certificatePath,

            "-out", pfxPath,

            "-keypbe", "PBE-SHA1-3DES",

            "-certpbe", "PBE-SHA1-3DES",

            "-macalg", "sha1",

            "-passout", "pass:" + password
        ]);

        const certificate =
            new X509Certificate(
                fs.readFileSync(certificatePath)
            );

        assert.equal(certificate.ca, false);

        assert.equal(
            certificate.subject,
            certificate.issuer
        );

        pfx = fs.readFileSync(pfxPath);

        assert.ok(

            pfx.length > 0 &&

            pfx.length <= 65536
        );

        return {

            pfx: pfx.toString("base64"),

            password,

            fingerprint256:
                certificate.fingerprint256
        };

    } finally {

        pfx?.fill(0);

        for (const filename of [

            keyPath,

            certificatePath,

            pfxPath,

            configPath

        ]) {

            fs.rmSync(filename, {

                force: true
            });
        }
    }
}

function buildFixture() {

    return buildOfflineNfceDraft({

        environment: "homologation",

        offlineTest: true,

        historicalTaxTest: true,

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

            cfop: "5405",

            csosn: "500",

            origin: "0",

            pisCst: "01",

            cofinsCst: "01",

            pisRate: "0.6500",

            cofinsRate: "3.0000",

            unit: "UN",

            ibsCbsCst: "",

            ibsCbsClass: ""
        },

        issuedAt:

            new Date(Date.now() - 10800000)

                .toISOString()

                .slice(0, 19) + "-03:00",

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

        
        phase = "synthetic_certificate";

        const certificate =
            createSyntheticCertificate();

        phase = "certificate_configuration";

        try {

            assert.equal(

                acbr.configGravarValor(

                    "DFe",

                    "DadosPFX",

                    certificate.pfx
                ),

                0
            );

            assert.equal(

                acbr.configGravarValor(

                    "DFe",

                    "Senha",

                    certificate.password
                ),

                0
            );

        } finally {

            certificate.pfx = null;

            certificate.password = null;
        }

        assert.equal(

            String(
                acbr.configLerValor(
                    "NFe",
                    "Ambiente"
                )
            ).trim(),

            "1"
        );

        phase = "adapter";

        adapter = createDraftAdapter(acbr);

        const draft = buildFixture();

        phase = "load";

        adapter.load(draft);

        
        phase = "sign";

        assert.equal(

            typeof acbr.LIB_Assinar,

            "function"
        );

        const signStatus =
            acbr.LIB_Assinar(

                acbr.getHandle()
            );

        if (signStatus !== 0) {

            fail("NFCE_SYNTHETIC_SIGNATURE_FAILED");
        }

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

            /<(?:\w+:)?(?:protNFe|nfeProc)\b/
        );

        phase = "signature_structure";

        assert.match(

            exported,

            /<(?:\w+:)?Signature(?:\s|>)/
        );

        assert.match(

            exported,

            /<(?:\w+:)?SignatureValue(?:\s|>)/
        );

        assert.match(

            exported,

            /<(?:\w+:)?DigestValue(?:\s|>)/
        );

        assert.ok(

            exported.includes(

                'URI="#NFe' +

                draft.accessKey +

                '"'
            )
        );

        // Confirmar que a assinatura utiliza
        // o certificado sintetico gerado.

        const embedded = exported.match(

            /<(?:\w+:)?X509Certificate(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?X509Certificate>/
        );

        assert.ok(

            embedded,

            "Certificado ausente na assinatura"
        );

        const embeddedCertificate =
            new X509Certificate(

                Buffer.from(

                    embedded[1].replace(/\s/g, ""),

                    "base64"
                )
            );

        assert.equal(

            embeddedCertificate.fingerprint256,

            certificate.fingerprint256
        );

        // =============================
        // VALIDAR CONTRA OS SCHEMAS
        // =============================

        phase = "historical_tax";

        assert.match(
            exported,
            /<ICMSSN500>/
        );

        assert.match(
            exported,
            /<vPIS>0.02<\/vPIS>/
        );

        assert.match(
            exported,
            /<vCOFINS>0.08<\/vCOFINS>/
        );

        phase = "schema_validation";

        assert.equal(

            typeof acbr.LIB_Validar,

            "function"
        );

        const validationStatus =
            acbr.LIB_Validar(

                acbr.getHandle()
            );

        if (validationStatus !== 0) {

            fail("NFCE_NATIVE_SCHEMA_VALIDATION_FAILED");
        }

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

                signed: true,

                syntheticCertificateMatched: true,

                signatureStructurePresent: true,

                schemaValidated: true,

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

    assert.equal(result.data.signed, true);

    assert.equal(
        result.data.syntheticCertificateMatched,
        true
    );

    assert.equal(
        result.data.signatureStructurePresent,
        true
    );

    assert.equal(result.data.schemaValidated, true);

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

    console.log("[OK] XML assinado pelo ACBr");

    console.log("[OK] Certificado sintetico confirmado");

    console.log("[OK] XML validado contra os schemas");

    console.log("[OK] Processo isolado finalizado");

    console.log("Banco acessado: NAO");

    console.log("PFX da empresa acessado: NAO");

    console.log("SEFAZ consultada: NAO");

    console.log("Nota fiscal emitida: NAO");

    console.log("\nDIAGNOSTICO DE ASSINATURA NFC-E APROVADO");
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

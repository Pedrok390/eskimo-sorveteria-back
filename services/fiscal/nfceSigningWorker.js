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
    validateInput
} = require("./fiscalVerificationWorker");

const {
    verifyCertificateOwnership
} = require("./acbrResponses");

const {
    createDraftAdapter
} = require("./acbrDraftAdapter");

const {
    formatMoney
} = require("./nfceDraft");

const {
    assertContingencyXml
} = require("./nfceContingency");

const ROOT = "C:\\Eskimo\\Fiscal\\ACBr";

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
// VALIDAR ENTRADA INTERNA
// =====================================

function validateSigningInput(input) {

    if (

        !input ||
        typeof input !== "object" ||
        Array.isArray(input)

    ) {

        fail("NFCE_SIGNING_INPUT_INVALID");
    }

    const allowed = [

        "pfx",
        "password",
        "serialNumber",
        "issuerCnpj",
        "fingerprint256",
        "draft"
    ];

    if (

        Object.keys(input).length !== allowed.length ||

        Object.keys(input).some(
            key => !allowed.includes(key)
        )

    ) {

        fail("NFCE_SIGNING_INPUT_INVALID");
    }

    validateInput({

        pfx: input.pfx,

        password: input.password,

        serialNumber: input.serialNumber,

        issuerCnpj: input.issuerCnpj
    });

    const draft = input.draft;

    if (

        typeof input.fingerprint256 !== "string" ||

        !/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/
            .test(input.fingerprint256) ||

        !draft ||

        draft.environment !== "homologation" ||

        draft.documentModel !== 65 ||

        draft.emissionEnabled !== false ||

        draft.signed !== false ||

        draft.authorized !== false ||

        draft.schemaValidated !== false ||

        typeof draft.xml !== "string" ||

        !/^\d{44}$/.test(draft.accessKey) ||

        draft.accessKey.slice(6, 20) !==
            input.issuerCnpj ||

        !draft.xml.includes(

            "<CNPJ>" +
            input.issuerCnpj +
            "</CNPJ>"
        ) ||

        !Number.isSafeInteger(draft.totalCents) ||

        draft.totalCents <= 0

    ) {

        fail("NFCE_SIGNING_DRAFT_INVALID");
    }

    if (

        draft.contingency === true ||

        draft.emissionType === 9 ||

        draft.accessKey[34] === "9"

    ) {

        assertContingencyXml(

            draft,

            draft.xml
        );

        if (

            crypto.createHash("sha256")

                .update(draft.xml, "utf8")

                .digest("hex") !== draft.xmlHash

        ) {

            fail("NFCE_CONTINGENCY_XML_INTEGRITY");
        }

    } else if (

        draft.accessKey[34] !== "1" ||

        /<tpEmis>9<\/tpEmis>/.test(draft.xml)

    ) {

        fail("NFCE_SIGNING_DRAFT_INVALID");
    }

    return true;
}

// =====================================
// CONFERIR DOCUMENTO ASSINADO
// =====================================

function inspectSignedDocument(xml, input) {

    const draft = input.draft;

    const total =
        formatMoney(draft.totalCents);

    if (

        typeof xml !== "string" ||

        Buffer.byteLength(xml, "utf8") > 262144 ||

        !xml.includes(
            'Id="NFe' + draft.accessKey + '"'
        ) ||

        !xml.includes("<tpAmb>2</tpAmb>") ||

        !xml.includes("<mod>65</mod>") ||

        !xml.includes(
            "<CNPJ>" + input.issuerCnpj + "</CNPJ>"
        ) ||

        !xml.includes("<vNF>" + total + "</vNF>") ||

        !(
                Number.isSafeInteger(input.draft.itemCount)

                    ? require("./nfceBasketIntegrity")
                        .paymentsMatch(input.draft.xml, xml)

                    : xml.includes("<vPag>" + total + "</vPag>")
            ) ||

        !xml.includes(
            'URI="#NFe' + draft.accessKey + '"'
        ) ||

        !/<(?:\w+:)?SignatureValue(?:\s|>)/
            .test(xml) ||

        !/<(?:\w+:)?DigestValue(?:\s|>)/
            .test(xml) ||

        /<!DOCTYPE|<!ENTITY|<(?:\w+:)?(?:protNFe|nfeProc)\b/i
            .test(xml)

    ) {

        fail("NFCE_SIGNED_DOCUMENT_INVALID");
    }

    const certificates = [

        ...xml.matchAll(

            /<(?:\w+:)?X509Certificate(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?X509Certificate>/g
        )
    ];

    if (certificates.length !== 1) {

        fail("NFCE_SIGNED_CERTIFICATE_INVALID");
    }

    let certificate;

    try {

        certificate = new crypto.X509Certificate(

            Buffer.from(

                certificates[0][1]
                    .replace(/\s/g, ""),

                "base64"
            )
        );

    } catch {

        fail("NFCE_SIGNED_CERTIFICATE_INVALID");
    }

    if (

        certificate.ca ||

        certificate.fingerprint256 !==
            input.fingerprint256

    ) {

        fail("NFCE_SIGNED_CERTIFICATE_MISMATCH");
    }

    return {

        accessKey: draft.accessKey,

        totalCents: draft.totalCents,

        fingerprint256:
            certificate.fingerprint256,

        xmlHash: crypto

            .createHash("sha256")

            .update(xml, "utf8")

            .digest("hex"),

        xmlBytes:
            Buffer.byteLength(xml, "utf8")
    };
}

// =====================================
// ASSINATURA NATIVA
// =====================================

function executeSigning(input) {

    let acbr;
    let adapter;
    let initialized = false;
    let result;

    let phase = "input";

    try {

        validateSigningInput(input);

        phase = "platform";

        if (

            process.platform !== "win32" ||

            process.arch !== "x64"

        ) {

            fail("NFCE_SIGNING_PLATFORM_INVALID");
        }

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

        if (acbr.inicializar() !== 0) {

            fail("NFCE_SIGNING_INITIALIZATION_FAILED");
        }

        initialized = true;

        phase = "configuration";

        applyHomologationConfiguration(

            acbr,

            paths.schemaDirectory
        );

        phase = "emission_configuration";

        const contingency =
            input.draft.contingency === true;

        const emissionMode =
            contingency ? "8" : "0";

        if (contingency) {

            if (

                acbr.configGravarValor(

                    "NFe",

                    "FormaEmissao",

                    emissionMode

                ) !== 0

            ) {

                fail("NFCE_CONTINGENCY_ACBR_CONFIGURATION");
            }
        }

        if (

            String(

                acbr.configLerValor(
                    "NFe",
                    "FormaEmissao"
                )

            ).trim() !== emissionMode

        ) {

            fail("NFCE_SIGNING_ENVIRONMENT_MISMATCH");
        }

        phase = "certificate";

        if (

            acbr.configGravarValor(

                "DFe",
                "DadosPFX",
                input.pfx

            ) !== 0 ||

            acbr.configGravarValor(

                "DFe",
                "Senha",
                input.password

            ) !== 0

        ) {

            fail("NFCE_SIGNING_CERTIFICATE_FAILED");
        }

        input.pfx = null;
        input.password = null;

        phase = "ownership";

        const ownership =
            verifyCertificateOwnership({

                response:
                    acbr.obterCertificados(),

                expectedSerial:
                    input.serialNumber,

                issuerCnpj:
                    input.issuerCnpj
            });

        if (ownership.ownershipVerified !== true) {

            fail("NFCE_SIGNING_OWNERSHIP_MISMATCH");
        }

        phase = "environment";

        for (const [section, key, expected] of [

            ["NFe", "Ambiente", "1"],

            ["NFe", "ModeloDF", "1"],

            ["DFe", "UF", "RJ"]

        ]) {

            if (

                String(

                    acbr.configLerValor(section, key)

                ).trim() !== expected

            ) {

                fail("NFCE_SIGNING_ENVIRONMENT_MISMATCH");
            }
        }

        phase = "load";

        adapter = createDraftAdapter(acbr);

        adapter.load(input.draft);

        phase = "sign";

        if (

            acbr.LIB_Assinar(
                acbr.getHandle()
            ) !== 0

        ) {

            fail("NFCE_SIGNING_FAILED");
        }

        phase = "schema_validation";

        if (

            acbr.LIB_Validar(
                acbr.getHandle()
            ) !== 0

        ) {

            fail("NFCE_SIGNING_SCHEMA_FAILED");
        }

        phase = "inspect";

        const xml =
            adapter.exportDraft(process.cwd());

        const inspected =
            inspectSignedDocument(xml, input);

        if (contingency) {

            assertContingencyXml(

                input.draft,

                xml
            );
        }

        result = {

            ok: true,

            data: {

                ...inspected,

                signedXml: xml,

                environment: "homologation",

                documentModel: 65,

                ownershipVerified: true,

                certificateMatched: true,

                signed: true,

                schemaValidated: true,

                authorized: false,

                transmitted: false,

                emissionEnabled: false
            }
        };

    } catch {

        // Nunca retornar senha, PFX,
        // XML ou mensagens nativas.

        result = {

            ok: false,

            code: "NFCE_SIGNING_WORKER_FAILED",

            phase
        };

    } finally {

        if (input && typeof input === "object") {

            input.pfx = null;

            input.password = null;
        }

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

                    code: "NFCE_SIGNING_CLEANUP_FAILED"
                };
            }
        }
    }

    return result;
}

// =====================================
// RECEBER MATERIAL SOMENTE VIA IPC
// =====================================

if (require.main === module) {

    if (

        typeof process.send !== "function" ||

        process.argv.length !== 2

    ) {

        process.exitCode = 1;

    } else {

        process.once("message", input => {

            const result = executeSigning(input);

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

    validateSigningInput,

    inspectSignedDocument,

    executeSigning
};

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const {
    createRequire
} = require("node:module");

const {
    hashXml,
    verifySignedXml
} = require("./nfceXmlIntegrity");

const {
    readSignedDigest,
    parseNativeResponse
} = require("./nfceTransmissionResponse");

function fail(code) {

    throw Object.assign(

        new Error(code),

        { code }
    );
}

// =====================================
// REUTILIZAR BUFFER DA BIBLIOTECA
// =====================================

function resolveConsultBuffer() {

    const entry = require.resolve(

        "@projetoacbr/acbrlib-nfe-node/dist/src"
    );

    const source = fs.readFileSync(entry, "utf8");

    const localRequire = createRequire(entry);

    const matches = [

        ...source.matchAll(
            /require\(["']([^"']*ACBrBuffer[^"']*)["']\)/gi
        )
    ];

    const candidates = [];

    for (const filename of new Set(

        matches.map(match => match[1])

    )) {

        const imported = localRequire(filename);

        const BufferClass =
            imported.default || imported;

        if (

            typeof BufferClass === "function" &&

            typeof BufferClass.prototype.getBuffer === "function" &&

            typeof BufferClass.prototype.getRefTamanhoBuffer === "function"

        ) {

            candidates.push(BufferClass);
        }
    }

    if (candidates.length !== 1) {

        fail("NFCE_NATIVE_BUFFER_UNAVAILABLE");
    }

    return candidates[0];
}

// =====================================
// CONFERIR AMBIENTE DA BIBLIOTECA
// =====================================

function assertHomologation(acbr) {

    for (const [section, field, expected] of [

        ["NFe", "Ambiente", "1"],

        ["NFe", "ModeloDF", "1"],

        ["NFe", "FormaEmissao", "0"],

        ["DFe", "UF", "RJ"]

    ]) {

        if (

            String(
                acbr.configLerValor(section, field)
            ).trim() !== expected

        ) {

            fail("NFCE_NATIVE_ENVIRONMENT_INVALID");
        }
    }
}

// =====================================
// RECUPERAR XML DA BIBLIOTECA
// =====================================

function exportNativeXml(acbr) {

    const filename =

        "nfce-native-" +

        crypto.randomBytes(12).toString("hex") +

        ".xml";

    const directory = process.cwd();

    const destination = path.join(
        directory,
        filename
    );

    try {

        const code = acbr.LIB_GravarXml(

            acbr.getHandle(),

            0,

            filename,

            directory + path.sep
        );

        if (code !== 0) {

            fail("NFCE_NATIVE_EXPORT_FAILED");
        }

        const stats = fs.lstatSync(destination);

        if (

            !stats.isFile() ||

            stats.isSymbolicLink() ||

            stats.size === 0 ||

            stats.size > 524288

        ) {

            fail("NFCE_NATIVE_EXPORT_INVALID");
        }

        return fs.readFileSync(destination, "utf8");

    } finally {

        fs.rmSync(destination, {
            force: true
        });
    }
}

// =====================================
// CARREGAR DOCUMENTO JA ASSINADO
// =====================================

function prepareSignedDocument(acbr, document) {

    assertHomologation(acbr);

    const metadata = {

        ...document,

        signed: true,

        xmlBytes: Buffer.byteLength(
            document.signedXml,
            "utf8"
        )
    };

    const integrity = verifySignedXml(metadata);

    if (

        !integrity.signatureVerified ||

        !integrity.qrCodePresent

    ) {

        fail("NFCE_NATIVE_SIGNATURE_INVALID");
    }

    const expected = {

        accessKey: document.accessKey,

        digest: readSignedDigest(

            document.signedXml,

            document.accessKey
        )
    };

    const handle = acbr.getHandle();

    if (

        acbr.LIB_LimparLista(handle) !== 0 ||

        acbr.LIB_CarregarXML(
            handle,
            document.signedXml
        ) !== 0 ||

        acbr.LIB_Validar(handle) !== 0

    ) {

        fail("NFCE_NATIVE_LOAD_FAILED");
    }

    const recovered = exportNativeXml(acbr);

    if (

        readSignedDigest(
            recovered,
            expected.accessKey
        ) !== expected.digest

    ) {

        fail("NFCE_NATIVE_DIGEST_CHANGED");
    }

    const recoveredIntegrity = verifySignedXml({

        ...metadata,

        signedXml: recovered,

        xmlHash: hashXml(recovered),

        xmlBytes: Buffer.byteLength(
            recovered,
            "utf8"
        )
    });

    if (

        !recoveredIntegrity.signatureVerified ||

        !recoveredIntegrity.qrCodePresent

    ) {

        fail("NFCE_NATIVE_RELOAD_INVALID");
    }

    return expected;
}

// =====================================
// CONSULTA NATIVA
// =====================================

function consultNative(acbr, accessKey) {

    const BufferClass = resolveConsultBuffer();

    const buffer = new BufferClass(524288);

    try {

        const code = acbr.LIB_Consultar(

            acbr.getHandle(),

            accessKey,

            false,

            buffer.getBuffer(),

            buffer.getRefTamanhoBuffer()
        );

        if (code !== 0) {

            fail("NFCE_NATIVE_CONSULT_FAILED");
        }

        return acbr._processaResult(buffer);

    } finally {

        if (

            typeof buffer[Symbol.dispose] === "function"

        ) {

            buffer[Symbol.dispose]();
        }
    }
}

// =====================================
// ADAPTADOR NATIVO
// =====================================

function createNativeTransmission(acbr) {

    async function prepare(document) {

        const expected = prepareSignedDocument(
            acbr,
            document
        );

        return {

            ...expected,

            nativeLoaded: true,

            signatureVerified: true,

            transmitted: false
        };
    }

    async function execute({

        action,

        document,

        lotNumber

    }) {

        if (!["send", "consult"].includes(action)) {

            fail("NFCE_NATIVE_ACTION_INVALID");
        }

        // BLOQUEIO INTENCIONAL.
        // Somente remover quando o servico protegido
        // e o credenciamento estiverem aprovados.

        fail("NFCE_REAL_TRANSMISSION_DISABLED");
    }

    return Object.freeze({

        prepare,

        execute
    });
}

// =====================================
// OPERACOES INTERNAS DE TRANSPORTE
// Ainda nao expostas pelo servico.
// =====================================

function executeNativeOperation(acbr, {

    action,

    document,

    lotNumber

}) {

    if (!["send", "consult"].includes(action)) {

        fail("NFCE_NATIVE_ACTION_INVALID");
    }

    if (

        action === "send" &&

        (

            !Number.isSafeInteger(lotNumber) ||

            lotNumber < 1 ||

            lotNumber > 2147483647

        )

    ) {

        fail("NFCE_NATIVE_LOT_INVALID");
    }

    const expected =
        prepareSignedDocument(acbr, document);

    assertHomologation(acbr);

    const response = action === "send"

        ? acbr.enviar(
            lotNumber,
            false,
            true,
            false
        )

        : consultNative(
            acbr,
            expected.accessKey
        );

    let processedXml = null;

    try {

        processedXml = exportNativeXml(acbr);

    } catch {

        // A falta do protocolo mantem
        // o resultado inconclusivo.
        // Nunca repetir o envio automaticamente.
    }

    return parseNativeResponse({

        response,

        processedXml

    }, expected);
}

module.exports = {

    resolveConsultBuffer,

    createNativeTransmission
};

"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");

const {
    spawnSync
} = require("node:child_process");

const {
    formatMoney
} = require("./nfceDraft");

const {
    buildFiscalProcessEnvironment
} = require("./acbrProcess");

function fail(code) {

    throw Object.assign(
        new Error(code),
        { code }
    );
}

function hashXml(xml) {

    if (

        typeof xml !== "string" ||

        !xml.length ||

        Buffer.byteLength(xml, "utf8") > 262144

    ) {

        fail("NFCE_XML_INVALID");
    }

    return crypto

        .createHash("sha256")

        .update(xml, "utf8")

        .digest("hex");
}

function verifySignedXml(document) {

    if (

        process.platform !== "win32" ||

        !document ||

        document.environment !== "homologation" ||

        document.documentModel !== 65 ||

        document.signed !== true ||

        document.schemaValidated !== true ||

        document.authorized !== false ||

        document.transmitted !== false ||

        document.emissionEnabled !== false ||

        !/^\d{44}$/.test(document.accessKey || "") ||

        !/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/
            .test(document.fingerprint256 || "") ||

        !Number.isSafeInteger(document.totalCents) ||

        document.totalCents <= 0

    ) {

        fail("NFCE_XML_METADATA_INVALID");
    }

    const xmlHash =
        hashXml(document.signedXml);

    if (

        xmlHash !== document.xmlHash ||

        Buffer.byteLength(
            document.signedXml,
            "utf8"
        ) !== document.xmlBytes

    ) {

        fail("NFCE_XML_HASH_MISMATCH");
    }

    const env =
        buildFiscalProcessEnvironment(
            os.tmpdir()
        );

    const executable = path.join(

        env.SystemRoot,

        "System32",

        "WindowsPowerShell",

        "v1.0",

        "powershell.exe"
    );

    const script = fs.readFileSync(

        path.join(
            __dirname,
            "verifyNfceXml.ps1"
        ),

        "utf8"
    );

    const encodedCommand = Buffer

        .from(script, "utf16le")

        .toString("base64");

    const payload = Buffer.from(

        JSON.stringify({

            xml: document.signedXml,

            accessKey: document.accessKey,

            total:
                formatMoney(document.totalCents),

            fingerprint256:
                document.fingerprint256
        }),

        "utf8"

    ).toString("base64");

    const execution = spawnSync(

        executable,

        [

            "-NoLogo",

            "-NoProfile",

            "-NonInteractive",

            "-EncodedCommand",

            encodedCommand
        ],

        {

            input: payload,

            encoding: "utf8",

            env,

            windowsHide: true,

            shell: false,

            timeout: 15000,

            maxBuffer: 65536
        }
    );

    if (

        execution.error ||

        execution.status !== 0

    ) {

        const phase = String(
            execution.stdout || ""
        ).trim();

        const allowed = [

            "input",

            "parse",

            "structure",

            "reference",

            "certificate",

            "signature"
        ];

        const identified =
            allowed.find(value =>
                phase === "FAIL:" + value
            );

        fail(

            "NFCE_XML_VERIFICATION_FAILED_" +

            (identified || "process").toUpperCase()
        );
    }

    let result;

    try {

        result = JSON.parse(
            execution.stdout.trim()
        );

    } catch {

        fail("NFCE_XML_VERIFICATION_RESPONSE_INVALID");
    }

    if (

        result.signatureVerified !== true ||

        typeof result.qrCodePresent !== "boolean"

    ) {

        fail("NFCE_XML_VERIFICATION_RESPONSE_INVALID");
    }

    return {

        signatureVerified: true,

        qrCodePresent:
            result.qrCodePresent,

        xmlHash
    };
}

module.exports = {

    hashXml,

    verifySignedXml
};

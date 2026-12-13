"use strict";

const { SaxesParser } = require("saxes");

const NFE_NS =
    "http://www.portalfiscal.inf.br/nfe";

const SIGNATURE_NS =
    "http://www.w3.org/2000/09/xmldsig#";

function fail(code) {

    throw Object.assign(
        new Error(code),
        { code }
    );
}

// =====================================
// LEITURA XML RESTRITA
// =====================================

function parseXml(xml) {

    if (
        typeof xml !== "string" ||
        !xml.trim() ||
        Buffer.byteLength(xml, "utf8") > 524288 ||
        /<!DOCTYPE|<!ENTITY/i.test(xml)
    ) {

        fail("NFCE_RESPONSE_XML_INVALID");
    }

    const parser = new SaxesParser({
        xmlns: true
    });

    const stack = [];

    let root = null;

    let count = 0;

    parser.on("error", () => {

        fail("NFCE_RESPONSE_XML_INVALID");
    });

    parser.on("doctype", () => {

        fail("NFCE_RESPONSE_XML_INVALID");
    });

    parser.on("opentag", tag => {

        count++;

        if (count > 10000 || stack.length > 40) {

            fail("NFCE_RESPONSE_XML_LIMIT");
        }

        const node = {

            name: tag.local,

            namespace: tag.uri,

            attributes: tag.attributes,

            text: "",

            children: []
        };

        const parent = stack.at(-1);

        if (parent) {

            parent.children.push(node);

        } else {

            if (root) {

                fail("NFCE_RESPONSE_XML_INVALID");
            }

            root = node;
        }

        stack.push(node);
    });

    function appendText(value) {

        const current = stack.at(-1);

        if (current) {

            current.text += value;
        }
    }

    parser.on("text", appendText);

    parser.on("cdata", appendText);

    parser.on("closetag", () => {

        stack.pop();
    });

    parser.write(xml).close();

    if (!root || stack.length) {

        fail("NFCE_RESPONSE_XML_INVALID");
    }

    return root;
}

function child(node, name, namespace = NFE_NS) {

    const matches = node.children.filter(item =>

        item.name === name &&

        item.namespace === namespace
    );

    if (matches.length !== 1) {

        fail("NFCE_RESPONSE_XML_FIELD_INVALID");
    }

    return matches[0];
}

function value(node, name, namespace = NFE_NS) {

    const field = child(node, name, namespace);

    if (field.children.length) {

        fail("NFCE_RESPONSE_XML_FIELD_INVALID");
    }

    return field.text.trim();
}

// =====================================
// DIGEST DO DOCUMENTO ASSINADO
// =====================================

function readSignedDigest(xml, accessKey) {

    const root = parseXml(xml);

    if (
        root.name !== "NFe" ||
        root.namespace !== NFE_NS
    ) {

        fail("NFCE_SIGNED_ROOT_INVALID");
    }

    const info = child(root, "infNFe");

    if (
        info.attributes.Id?.value !==
        "NFe" + accessKey
    ) {

        fail("NFCE_SIGNED_KEY_MISMATCH");
    }

    const signature = child(
        root,
        "Signature",
        SIGNATURE_NS
    );

    const signedInfo = child(
        signature,
        "SignedInfo",
        SIGNATURE_NS
    );

    const reference = child(
        signedInfo,
        "Reference",
        SIGNATURE_NS
    );

    if (
        reference.attributes.URI?.value !==
        "#NFe" + accessKey
    ) {

        fail("NFCE_SIGNED_REFERENCE_INVALID");
    }

    const digest = value(
        reference,
        "DigestValue",
        SIGNATURE_NS
    ).replace(/\s/g, "");

    if (
        !/^[A-Za-z0-9+/]+={0,2}$/.test(digest) ||
        ![20, 32].includes(
            Buffer.from(digest, "base64").length
        ) ||
        Buffer.from(digest, "base64")
            .toString("base64") !== digest
    ) {

        fail("NFCE_SIGNED_DIGEST_INVALID");
    }

    return digest;
}

// =====================================
// RETORNO DE AUTORIZACAO
// =====================================

function parseAuthorizationProtocol(
    xml,
    expected
) {

    const root = parseXml(xml);

    if (
        root.name !== "protNFe" ||
        !["", NFE_NS].includes(root.namespace)
    ) {

        fail("NFCE_PROTOCOL_ROOT_INVALID");
    }

    if (root.attributes.versao?.value !== "4.00") {

        fail("NFCE_PROTOCOL_VERSION_INVALID");
    }

    const namespace = root.namespace;

    const info = child(
        root,
        "infProt",
        namespace
    );

    const environment = value(info, "tpAmb", namespace);

    const accessKey = value(info, "chNFe", namespace);

    const status = value(info, "cStat", namespace);

    if (
        environment !== "2" ||
        accessKey !== expected.accessKey
    ) {

        fail("NFCE_PROTOCOL_CONTEXT_MISMATCH");
    }

    if (status !== "100") {

        fail("NFCE_PROTOCOL_NOT_AUTHORIZED");
    }

    const protocol = value(info, "nProt", namespace);

    const digest = value(info, "digVal", namespace)
        .replace(/\s/g, "");

    const receivedAt = value(info, "dhRecbto", namespace);

    if (
        !/^\d{15}$/.test(protocol) ||
        digest !== expected.digest ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/
            .test(receivedAt) ||
        !Number.isFinite(Date.parse(receivedAt))
    ) {

        fail("NFCE_PROTOCOL_DATA_INVALID");
    }

    return {

        status: "authorized",

        cStat: 100,

        accessKey,

        protocol,

        digest,

        receivedAt,

        protocolXml: xml,

        environment: "homologation"
    };
}

// =====================================
// INTERPRETAR RESPOSTA INI DO ACBR
// =====================================

function parseAcbrResponse(
    response,
    expected,
    recoveredProtocol = null
) {

    if (
        typeof response !== "string" ||
        !response.trim() ||
        Buffer.byteLength(response, "utf8") > 524288
    ) {

        return {

            status: "unknown",

            reason: "INVALID_RESPONSE"
        };
    }

    try {

        const sections = [];

        let current = null;

        for (const line of response.split(/\r?\n/)) {

            const header =
                line.trim().match(/^\[([^\]]+)\]$/);

            if (header) {

                current = {

                    name: header[1].toLowerCase(),

                    fields: new Map()
                };

                sections.push(current);

                continue;
            }

            const separator = line.indexOf("=");

            if (!current || separator < 1) {

                continue;
            }

            const key = line
                .slice(0, separator)
                .trim()
                .toLowerCase();

            const field = line
                .slice(separator + 1)
                .trim();

            if (current.fields.has(key)) {

                fail("NFCE_RESPONSE_AMBIGUOUS");
            }

            current.fields.set(key, field);
        }

        const documents = sections.filter(section =>

            /^nfe\d+$/.test(section.name)
        );

        if (documents.length > 1) {

            fail("NFCE_RESPONSE_AMBIGUOUS");
        }

        const section = documents[0] ||

            sections.find(item =>

                item.name === "consulta"
            ) ||

            sections.find(item =>

                item.name === "envio"
            );

        if (!section) {

            fail("NFCE_RESPONSE_INVALID");
        }

        const relevantSections = sections.filter(item =>

            /^nfe\d+$/.test(item.name) ||

            ["envio", "retorno", "consulta"].includes(
                item.name
            )
        );

        if (

            new Set(
                relevantSections.map(item => item.name)
            ).size !== relevantSections.length

        ) {

            fail("NFCE_RESPONSE_AMBIGUOUS");
        }

        for (const item of relevantSections) {

            const fields = item.fields;

            if (

                (fields.has("tpamb") &&
                    fields.get("tpamb") !== "2") ||

                (fields.has("cuf") &&
                    fields.get("cuf") !== "33") ||

                (fields.has("chnfe") &&
                    fields.get("chnfe") !== expected.accessKey) ||

                (fields.has("chdfe") &&
                    fields.get("chdfe") !== expected.accessKey)

            ) {

                fail("NFCE_RESPONSE_CONTEXT_INVALID");
            }
        }

        const fields = section.fields;

        const status = fields.get("cstat");

        const environment = fields.get("tpamb");

        const key =
            fields.get("chdfe") ||
            fields.get("chnfe");

        const state = fields.get("cuf");

        if (
            !/^\d{3}$/.test(status || "") ||
            environment !== "2" ||
            (key && key !== expected.accessKey) ||
            (state && state !== "33")
        ) {

            fail("NFCE_RESPONSE_CONTEXT_INVALID");
        }

        // Somente autorizar mediante protocolo
        // completo e digest correspondente.

        if (status === "100") {

            const protocolXml =
                fields.get("xml") || recoveredProtocol;

            if (!protocolXml) {

                return {

                    status: "unknown",

                    reason: "PROTOCOL_REQUIRED",

                    cStat: 100
                };
            }

            const result =
                parseAuthorizationProtocol(
                    protocolXml,
                    expected
                );

            if (
                fields.get("nprot") &&
                fields.get("nprot") !== result.protocol
            ) {

                fail("NFCE_RESPONSE_PROTOCOL_MISMATCH");
            }

            if (
                fields.get("digval") &&
                fields.get("digval") !== result.digest
            ) {

                fail("NFCE_RESPONSE_DIGEST_MISMATCH");
            }

            return result;
        }

        // Duplicidade, processamento pendente,
        // consulta sem resultado e demais retornos
        // nao autorizam uma nova emissao automatica.

        return {

            status: "review_required",

            cStat: Number(status),

            reason: "SEFAZ_RESPONSE_REQUIRES_REVIEW"
        };

    } catch {

        return {

            status: "unknown",

            reason: "RESPONSE_VALIDATION_FAILED"
        };
    }
}

// =====================================
// INTERPRETAR XML PROCESSADO PELO ACBR
// =====================================

function parseNativeResponse(result, expected) {

    const direct = parseAcbrResponse(
        result?.response,
        expected
    );

    if (

        direct.status !== "unknown" ||

        direct.reason !== "PROTOCOL_REQUIRED"

    ) {

        return direct;
    }

    try {

        const xml = result.processedXml;

        const root = parseXml(xml);

        if (

            root.name !== "nfeProc" ||

            root.namespace !== NFE_NS ||

            root.attributes.versao?.value !== "4.00"

        ) {

            fail("NFCE_PROCESSED_XML_INVALID");
        }

        const nfe = child(root, "NFe");

        const info = child(nfe, "infNFe");

        if (

            info.attributes.Id?.value !==
                "NFe" + expected.accessKey

        ) {

            fail("NFCE_PROCESSED_KEY_MISMATCH");
        }

        const ide = child(info, "ide");

        if (

            value(ide, "tpAmb") !== "2" ||

            value(ide, "mod") !== "65"

        ) {

            fail("NFCE_PROCESSED_CONTEXT_MISMATCH");
        }

        const signature = child(
            nfe,
            "Signature",
            SIGNATURE_NS
        );

        const signedInfo = child(
            signature,
            "SignedInfo",
            SIGNATURE_NS
        );

        const reference = child(
            signedInfo,
            "Reference",
            SIGNATURE_NS
        );

        if (

            reference.attributes.URI?.value !==
                "#NFe" + expected.accessKey ||

            value(
                reference,
                "DigestValue",
                SIGNATURE_NS
            ).replace(/\s/g, "") !== expected.digest

        ) {

            fail("NFCE_PROCESSED_DIGEST_MISMATCH");
        }

        // Exigir exatamente um protocolo no XML.

        child(root, "protNFe");

        const protocols = [

            ...xml.matchAll(
                /<protNFe(?:\s[^>]*?)?>[\s\S]*?<\/protNFe\s*>/g
            )
        ];

        if (protocols.length !== 1) {

            fail("NFCE_PROCESSED_PROTOCOL_INVALID");
        }

        return parseAcbrResponse(

            result.response,

            expected,

            protocols[0][0]
        );

    } catch {

        return {

            status: "unknown",

            reason: "PROCESSED_XML_VALIDATION_FAILED"
        };
    }
}

module.exports = {

    parseXml,

    parseNativeResponse,

    readSignedDigest,

    parseAuthorizationProtocol,

    parseAcbrResponse
};

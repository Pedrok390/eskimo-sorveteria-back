"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {

    parseAcbrResponse,

    parseAuthorizationProtocol

} = require("../services/fiscal/nfceTransmissionResponse");

const {

    validateTransmissionReadiness

} = require("../services/fiscal/nfceTransmission");

const KEY =
    "33261211222333000181650010000000011123456780";

const DIGEST =
    Buffer.alloc(20, 1).toString("base64");

const EXPECTED = {

    accessKey: KEY,

    digest: DIGEST
};

function protocol() {

    return [

        '<protNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">',

        "<infProt>",

        "<tpAmb>2</tpAmb>",

        "<verAplic>SIMULACAO</verAplic>",

        "<chNFe>" + KEY + "</chNFe>",

        "<dhRecbto>2026-12-13T11:00:00-03:00</dhRecbto>",

        "<nProt>133260000000001</nProt>",

        "<digVal>" + DIGEST + "</digVal>",

        "<cStat>100</cStat>",

        "<xMotivo>TESTE SIMULADO</xMotivo>",

        "</infProt>",

        "</protNFe>"

    ].join("");
}

function response() {

    return [

        "[Envio]",

        "CStat=100",

        "TpAmb=2",

        "CUF=33",

        "[NFe1]",

        "CStat=100",

        "TpAmb=2",

        "chDFe=" + KEY,

        "NProt=133260000000001",

        "XML=" + protocol()

    ].join("\n");
}

test("Protocolo simulado completo interpretado", () => {

    const result =
        parseAcbrResponse(response(), EXPECTED);

    assert.equal(result.status, "authorized");

    assert.equal(result.cStat, 100);
});

test("Codigo 100 isolado nao confirma autorizacao", () => {

    const result = parseAcbrResponse(

        "[Envio]\nCStat=100\nTpAmb=2",

        EXPECTED
    );

    assert.equal(result.status, "unknown");
});

test("Digest divergente bloqueia autorizacao", () => {

    assert.throws(

        () => parseAuthorizationProtocol(

            protocol(),

            {

                ...EXPECTED,

                digest: "INVALIDO"
            }
        ),

        { code: "NFCE_PROTOCOL_DATA_INVALID" }
    );
});

test("Protocolo de producao rejeitado", () => {

    const result = parseAcbrResponse(

        response().replace(

            "<tpAmb>2</tpAmb>",

            "<tpAmb>1</tpAmb>"
        ),

        EXPECTED
    );

    assert.equal(result.status, "unknown");
});

test("Duplicidade exige reconciliacao", () => {

    const result = parseAcbrResponse(

        "[Envio]\nCStat=204\nTpAmb=2\nCUF=33",

        EXPECTED
    );

    assert.equal(result.status, "review_required");

    assert.equal(result.cStat, 204);
});

test("Resposta incompleta permanece desconhecida", () => {

    assert.equal(

        parseAcbrResponse("", EXPECTED).status,

        "unknown"
    );
});

test("Campos duplicados rejeitados", () => {

    const result = parseAcbrResponse(

        response() + "\nCStat=100",

        EXPECTED
    );

    assert.equal(result.status, "unknown");
});

test("Credenciamento pendente bloqueia transmissao", () => {

    const confirmed = {

        status: "confirmed",

        matchesCurrentSnapshot: true,

        validity: { current: true }
    };

    assert.throws(

        () => validateTransmissionReadiness({

            environment: "homologation",

            documentModel: 65,

            checks: {

                automatic: {

                    ...confirmed,

                    status: "passed"
                },

                registration_cisc: confirmed,

                credential_homologation_ccc: {

                    ...confirmed,

                    status: "pending"
                }
            }
        }),

        { code: "NFCE_TRANSMISSION_CREDENTIAL_REQUIRED" }
    );
});


test("Protocolo ACBr sem namespace explicito aceito", () => {

    const raw = response().replace(

        ' xmlns="http://www.portalfiscal.inf.br/nfe"',

        ""
    );

    assert.equal(

        parseAcbrResponse(raw, EXPECTED).status,

        "authorized"
    );
});

test("Ambiente divergente no cabecalho bloqueado", () => {

    const raw = response().replace(

        "TpAmb=2",

        "TpAmb=1"
    );

    assert.equal(

        parseAcbrResponse(raw, EXPECTED).status,

        "unknown"
    );
});

test("Consulta sem protocolo XML permanece inconclusiva", () => {

    const result = parseAcbrResponse(

        "[Consulta]\nCStat=100\nTpAmb=2\nchDFe=" + KEY,

        EXPECTED
    );

    assert.equal(result.status, "unknown");

    assert.equal(result.reason, "PROTOCOL_REQUIRED");
});


test("Protocolo recuperado do XML processado", () => {

    const { parseNativeResponse } =
        require("../services/fiscal/nfceTransmissionResponse");

    const nfe = [

        "<NFe>",

        '<infNFe Id="NFe' + KEY + '">',

        "<ide><tpAmb>2</tpAmb><mod>65</mod></ide>",

        "</infNFe>",

        '<Signature xmlns="http://www.w3.org/2000/09/xmldsig#">',

        "<SignedInfo>",

        '<Reference URI="#NFe' + KEY + '">',

        "<DigestValue>" + DIGEST + "</DigestValue>",

        "</Reference>",

        "</SignedInfo>",

        "</Signature>",

        "</NFe>"

    ].join("");

    const processedXml = [

        '<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">',

        nfe,

        protocol(),

        "</nfeProc>"

    ].join("");

    const result = parseNativeResponse({

        response: [

            "[Consulta]",

            "CStat=100",

            "TpAmb=2",

            "CUF=33",

            "chDFe=" + KEY

        ].join("\n"),

        processedXml

    }, EXPECTED);

    assert.equal(result.status, "authorized");

    assert.equal(result.protocol, "133260000000001");
});

test("XML processado de outra nota rejeitado", () => {

    const { parseNativeResponse } =
        require("../services/fiscal/nfceTransmissionResponse");

    const result = parseNativeResponse({

        response: "[Consulta]\nCStat=100\nTpAmb=2",

        processedXml: protocol()

    }, EXPECTED);

    assert.equal(result.status, "unknown");
});

test("Adaptador nativo nao permite envio nesta etapa", async () => {

    const { createNativeTransmission } =
        require("../services/fiscal/acbrNativeTransmission");

    const adapter = createNativeTransmission({});

    await assert.rejects(

        adapter.execute({
            action: "send"
        }),

        { code: "NFCE_REAL_TRANSMISSION_DISABLED" }
    );
});

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const path = require("node:path");

const {

    HOMOLOGATION,

    getAcbrPaths,

    getHomologationConfiguration,

    applyHomologationConfiguration

} = require("../services/fiscal/acbrConfiguration");

const {

    verifyCertificateOwnership,

    parseServiceStatus

} = require("../services/fiscal/acbrResponses");

// Dados exclusivamente ficticios.

const CNPJ = "11222333000181";

const SERIAL = "AABB1234";

const SCHEMAS = path.resolve("schemas");

// =====================================
// SIMULAR ACBR
// =====================================

function mockAcbr() {

    const values = new Map();

    return {

        values,

        configGravarValor(section, key, value) {

            values.set(
                section + "." + key,
                value
            );

            return 0;
        },

        configLerValor(section, key) {

            return values.get(
                section + "." + key
            );
        }
    };
}

// =====================================
// CONFIGURACAO
// =====================================

test("Emissao permanece desabilitada", () => {

    assert.equal(
        HOMOLOGATION.emissionEnabled,
        false
    );

    assert.equal(
        HOMOLOGATION.documentModel,
        65
    );
});

test("Caminho relativo do ACBr rejeitado", () => {

    assert.throws(

        () => getAcbrPaths("relative"),

        { code: "ACBR_ROOT_INVALID" }
    );
});

test("Configuracao exclusiva de homologacao", () => {

    const config = new Map(

        getHomologationConfiguration(SCHEMAS)

            .map(([section, key, value]) => [

                section + "." + key,

                value
            ])
    );

    assert.equal(
        config.get("NFe.Ambiente"),
        "1"
    );

    assert.equal(
        config.get("NFe.ModeloDF"),
        "1"
    );

    assert.equal(
        config.get("NFe.VersaoQRCode"),
        "3"
    );

    assert.equal(
        config.get("NFe.CSC"),
        ""
    );
});

test("Aplicacao da configuracao fiscal", () => {

    assert.equal(

        applyHomologationConfiguration(

            mockAcbr(),

            SCHEMAS
        ),

        true
    );
});

test("Configuracao de producao rejeitada", () => {

    const acbr = mockAcbr();

    const original = acbr.configLerValor;

    acbr.configLerValor = function(section, key) {

        if (

            section === "NFe" &&

            key === "Ambiente"

        ) {

            return "0";
        }

        return original.call(
            this, section, key
        );
    };

    assert.throws(

        () => applyHomologationConfiguration(

            acbr,

            SCHEMAS
        ),

        { code: "ACBR_CONFIGURATION_MISMATCH" }
    );
});

// =====================================
// TITULARIDADE
// =====================================

function verify(response) {

    return verifyCertificateOwnership({

        response,

        expectedSerial: SERIAL,

        issuerCnpj: CNPJ
    });
}

const certificateResponse =

    SERIAL +

    "|EMPRESA TESTE|" +

    CNPJ +

    "|31/12/2099|AC TESTE";

test("Certificado com cinco campos", () => {

    assert.equal(

        verify(certificateResponse)
            .ownershipVerified,

        true
    );
});

test("Certificado com sete campos", () => {

    const result = verify(

        certificateResponse +

        "|CAMPO ADICIONAL|CAMPO ADICIONAL"
    );

    assert.equal(result.fieldCount, 7);

    assert.equal(
        result.ownershipVerified,
        true
    );
});

test("Certificado de outra empresa", () => {

    const result = verify(

        certificateResponse.replace(

            CNPJ,

            "11444777000161"
        )
    );

    assert.equal(
        result.ownershipVerified,
        false
    );
});

test("CNPJ invalido rejeitado", () => {

    assert.throws(

        () => verify(

            certificateResponse.replace(

                CNPJ,

                "00000000000000"
            )
        ),

        { code: "CERTIFICATE_CNPJ_INVALID" }
    );
});

test("Numero de serie diferente rejeitado", () => {

    assert.throws(

        () => verify(

            certificateResponse.replace(

                SERIAL,

                "FFFF1234"
            )
        ),

        { code: "CERTIFICATE_NOT_UNIQUE" }
    );
});

test("Certificados duplicados rejeitados", () => {

    assert.throws(

        () => verify(

            certificateResponse +

            "\n" +

            certificateResponse
        ),

        { code: "CERTIFICATE_NOT_UNIQUE" }
    );
});

test("Formato desconhecido rejeitado", () => {

    assert.throws(

        () => verify(

            certificateResponse + "|EXTRA"
        ),

        { code: "CERTIFICATE_FORMAT_UNSUPPORTED" }
    );
});

// =====================================
// COMUNICACAO SEFAZ
// =====================================

const serviceResponse =

    "[Status]\r\n" +

    "CStat=107\r\n" +

    "TpAmb=2\r\n" +

    "CUF=33\r\n";

test("SEFAZ operacional em homologacao", () => {

    const result = parseServiceStatus(
        serviceResponse
    );

    assert.equal(result.operational, true);

    assert.equal(result.tpAmb, 2);

    assert.equal(result.cUF, 33);
});

test("SEFAZ indisponivel nao aprovada", () => {

    const result = parseServiceStatus(

        serviceResponse.replace(
            "107", "108"
        )
    );

    assert.equal(
        result.operational,
        false
    );
});

test("Resposta de producao rejeitada", () => {

    assert.throws(

        () => parseServiceStatus(

            serviceResponse.replace(

                "TpAmb=2",

                "TpAmb=1"
            )
        ),

        { code: "SEFAZ_ENVIRONMENT_MISMATCH" }
    );
});

test("Resposta de outra UF rejeitada", () => {

    assert.throws(

        () => parseServiceStatus(

            serviceResponse.replace(

                "CUF=33",

                "CUF=35"
            )
        ),

        { code: "SEFAZ_STATE_MISMATCH" }
    );
});

test("Resposta incompleta rejeitada", () => {

    assert.throws(

        () => parseServiceStatus(
            "CStat=107"
        ),

        { code: "SEFAZ_RESPONSE_INVALID" }
    );
});

test("Resposta ambigua rejeitada", () => {

    assert.throws(

        () => parseServiceStatus(

            serviceResponse + "TpAmb=1"
        ),

        { code: "SEFAZ_RESPONSE_AMBIGUOUS" }
    );
});

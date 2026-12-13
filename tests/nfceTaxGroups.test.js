"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {

    parseRate,

    calculatePercentageTax,

    buildContribution,

    buildIcmsGroup

} = require("../services/fiscal/nfceTaxGroups");

test("Aliquota PIS convertida sem ponto flutuante", () => {

    assert.equal(
        parseRate("0.65"),
        6500n
    );
});

test("Aliquota COFINS convertida sem ponto flutuante", () => {

    assert.equal(
        parseRate("3.00"),
        30000n
    );
});

test("Aliquota acima de 100 rejeitada", () => {

    assert.throws(

        () => parseRate("101"),

        { code: "NFCE_TAX_RATE_INVALID" }
    );
});

test("Aliquota vazia rejeitada", () => {

    assert.throws(

        () => parseRate(""),

        { code: "NFCE_TAX_RATE_INVALID" }
    );
});

test("Base negativa rejeitada", () => {

    assert.throws(

        () => calculatePercentageTax(-100, "3"),

        { code: "NFCE_TAX_BASE_INVALID" }
    );
});

test("Base fracionaria em centavos rejeitada", () => {

    assert.throws(

        () => calculatePercentageTax(1.5, "3"),

        { code: "NFCE_TAX_BASE_INVALID" }
    );
});

test("PIS sobre base ficticia de 100 reais", () => {

    assert.equal(

        calculatePercentageTax(
            10000,
            "0.65"
        ),

        65
    );
});

test("COFINS sobre base ficticia de 100 reais", () => {

    assert.equal(

        calculatePercentageTax(
            10000,
            "3.00"
        ),

        300
    );
});

test("PIS arredondado para centavos", () => {

    assert.equal(

        calculatePercentageTax(
            2850,
            "0.65"
        ),

        19
    );
});

test("COFINS arredondado para centavos", () => {

    assert.equal(

        calculatePercentageTax(
            2850,
            "3.00"
        ),

        86
    );
});

test("Base zero produz tributo zero", () => {

    assert.equal(

        calculatePercentageTax(
            0,
            "3"
        ),

        0
    );
});

test("Grupo PISAliq possui base e valor corretos", () => {

    const result = buildContribution(

        "PIS",
        "01",
        "0.65",
        2850
    );

    assert.equal(result.cents, 19);

    assert.match(
        result.xml,
        /<PISAliq>/
    );

    assert.match(
        result.xml,
        /<vBC>28.50<\/vBC>/
    );

    assert.match(
        result.xml,
        /<pPIS>0.65<\/pPIS>/
    );

    assert.match(
        result.xml,
        /<vPIS>0.19<\/vPIS>/
    );
});

test("Grupo COFINSAliq possui base e valor corretos", () => {

    const result = buildContribution(

        "COFINS",
        "01",
        "3.00",
        2850
    );

    assert.equal(result.cents, 86);

    assert.match(
        result.xml,
        /<COFINSAliq>/
    );

    assert.match(
        result.xml,
        /<vCOFINS>0.86<\/vCOFINS>/
    );
});

test("Base de PIS precisa ser explicitamente fornecida", () => {

    assert.throws(

        () => buildContribution(
            "PIS",
            "01",
            "0.65"
        ),

        { code: "NFCE_TAX_BASE_INVALID" }
    );
});

test("Grupo anterior PISNT preservado", () => {

    const result = buildContribution(

        "PIS",
        "07",
        "0",
        0
    );

    assert.equal(result.cents, 0);

    assert.equal(

        result.xml,

        "<PIS><PISNT><CST>07</CST></PISNT></PIS>"
    );
});

test("Tributacao isenta com aliquota positiva rejeitada", () => {

    assert.throws(

        () => buildContribution(
            "PIS",
            "07",
            "0.65",
            0
        ),

        { code: "NFCE_TAX_EXEMPT_CONFLICT" }
    );
});

test("CST ainda nao implementado rejeitado", () => {

    assert.throws(

        () => buildContribution(
            "PIS",
            "99",
            "0",
            0
        ),

        { code: "NFCE_TAX_CST_UNSUPPORTED" }
    );
});

test("Grupo ICMSSN500 experimental gerado", () => {

    const result = buildIcmsGroup({

        origin: "0",

        csosn: "500",

        cfop: "5405"
    });

    assert.equal(

        result.xml,

        "<ICMS><ICMSSN500>" +
        "<orig>0</orig>" +
        "<CSOSN>500</CSOSN>" +
        "</ICMSSN500></ICMS>"
    );

    assert.equal(
        result.retainedStReviewed,
        false
    );
});

test("Grupo ICMSSN102 preservado", () => {

    const result = buildIcmsGroup({

        origin: "0",

        csosn: "102",

        cfop: "5102"
    });

    assert.match(
        result.xml,
        /<ICMSSN102>/
    );
});

test("Combinacao nao implementada rejeitada", () => {

    assert.throws(

        () => buildIcmsGroup({

            origin: "0",

            csosn: "500",

            cfop: "5102"
        }),

        { code: "NFCE_TAX_ICMS_UNSUPPORTED" }
    );
});

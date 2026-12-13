"use strict";

const {
    formatMoney
} = require("./nfceDraft");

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
// VALIDAR BASE MONETARIA
// =====================================

function validateBase(value) {

    if (

        !Number.isSafeInteger(value) ||

        value < 0 ||

        value > 9999999999999

    ) {

        fail("NFCE_TAX_BASE_INVALID");
    }

    return value;
}

// =====================================
// CONVERTER ALIQUOTA EM INTEIRO
// =====================================

function parseRate(value) {

    if (

        typeof value !== "string" ||

        !/^\d{1,3}(?:\.\d{1,4})?$/.test(value)

    ) {

        fail("NFCE_TAX_RATE_INVALID");
    }

    const [whole, fraction = ""] =
        value.split(".");

    const scaled =

        BigInt(whole) * 10000n +

        BigInt(fraction.padEnd(4, "0"));

    if (scaled > 1000000n) {

        fail("NFCE_TAX_RATE_INVALID");
    }

    return scaled;
}

// =====================================
// CALCULAR TRIBUTO EM CENTAVOS
// =====================================

function calculatePercentageTax(
    baseCents,
    rate
) {

    validateBase(baseCents);

    const scaled = parseRate(rate);

    // Arredondamento para o centavo
    // mais proximo, sem ponto flutuante.

    const result = (

        BigInt(baseCents) * scaled +

        500000n

    ) / 1000000n;

    return Number(result);
}

// =====================================
// GRUPOS PIS E COFINS
// =====================================

function buildContribution(
    kind,
    cst,
    rate,
    baseCents
) {

    if (!["PIS", "COFINS"].includes(kind)) {

        fail("NFCE_TAX_KIND_INVALID");
    }

    if (cst === "07") {

        if (

            parseRate(rate) !== 0n ||

            baseCents !== 0

        ) {

            fail("NFCE_TAX_EXEMPT_CONFLICT");
        }

        return {

            cents: 0,

            xml:

                "<" + kind + ">" +

                "<" + kind + "NT>" +

                "<CST>07</CST>" +

                "</" + kind + "NT>" +

                "</" + kind + ">"
        };
    }

    if (cst !== "01") {

        fail("NFCE_TAX_CST_UNSUPPORTED");
    }

    const cents =
        calculatePercentageTax(
            baseCents,
            rate
        );

    return {

        cents,

        xml:

            "<" + kind + ">" +

            "<" + kind + "Aliq>" +

            "<CST>01</CST>" +

            "<vBC>" +

                formatMoney(baseCents) +

            "</vBC>" +

            "<p" + kind + ">" +

                rate +

            "</p" + kind + ">" +

            "<v" + kind + ">" +

                formatMoney(cents) +

            "</v" + kind + ">" +

            "</" + kind + "Aliq>" +

            "</" + kind + ">"
    };
}

// =====================================
// GRUPO ICMS SIMPLES NACIONAL
// =====================================

function buildIcmsGroup(
    profile,
    { historicalTaxTest = false } = {}
) {

    if (

        !profile ||

        typeof profile.origin !== "string" ||

        !/^[0-8]$/.test(profile.origin)

    ) {

        fail("NFCE_TAX_ORIGIN_INVALID");
    }

    const allowed = {

        "102": "5102",

        "500": "5405"
    };

    if (

        !Object.hasOwn(allowed, profile.csosn) ||

        allowed[profile.csosn] !== profile.cfop

    ) {

        fail("NFCE_TAX_ICMS_UNSUPPORTED");
    }

    const group =
        "ICMSSN" + profile.csosn;

    // Valores observados nos XMLs antigos.
    // Permitidos exclusivamente no teste
    // historico controlado.

    const retainedStXml =

        historicalTaxTest === true &&
        profile.csosn === "500"

            ? "<vBCSTRet>0.00</vBCSTRet>" +
              "<pST>0.0000</pST>" +
              "<vICMSSubstituto>0.00</vICMSSubstituto>" +
              "<vICMSSTRet>0.00</vICMSSTRet>"

            : "";

    return {

        // Estrutura inicial experimental.
        // Nao afirmar que os valores de
        // ICMS-ST retido anteriormente
        // sejam iguais a zero.

        xml:

            "<ICMS><" + group + ">" +

            "<orig>" +

                profile.origin +

            "</orig>" +

            "<CSOSN>" +

                profile.csosn +

            "</CSOSN>" +

            retainedStXml +

            "</" + group + "></ICMS>",

        retainedStReviewed: false
    };
}

module.exports = {

    parseRate,

    calculatePercentageTax,

    buildContribution,

    buildIcmsGroup
};

"use strict";

const {
    isValidCnpj
} = require("../../utils/validateCnpj");

const {
    validGtin
} = require("../../utils/fiscalProductSettings");

// =====================================
// CONSTANTES DO PROTOTIPO
// =====================================

const HOMOLOGATION_DESCRIPTION =
    "NOTA FISCAL EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL";

function fail(code) {

    throw Object.assign(
        new Error(code),
        { code }
    );
}

// =====================================
// PROTEGER CONTEUDO XML
// =====================================

function escapeXml(value) {

    if (
        typeof value !== "string" ||
        /[\u0000-\u001f\u007f]/.test(value)
    ) {

        fail("NFCE_TEXT_INVALID");
    }

    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
}

function text(value, max, min = 1) {

    if (
        typeof value !== "string" ||
        value.trim().length < min ||
        value.trim().length > max
    ) {

        fail("NFCE_TEXT_INVALID");
    }

    return escapeXml(value.trim());
}

function digits(value, size) {

    if (
        typeof value !== "string" ||
        !new RegExp("^\\d{" + size + "}$").test(value)
    ) {

        fail("NFCE_CODE_INVALID");
    }

    return value;
}

function integer(value, min, max) {

    if (
        !Number.isSafeInteger(value) ||
        value < min ||
        value > max
    ) {

        fail("NFCE_NUMBER_INVALID");
    }

    return value;
}

// =====================================
// VALORES MONETARIOS
// =====================================

function formatMoney(cents) {

    integer(cents, 0, 9999999999999);

    return (
        Math.floor(cents / 100) +
        "." +
        String(cents % 100).padStart(2, "0")
    );
}

// =====================================
// DIGITO VERIFICADOR DA CHAVE
// =====================================

function calculateCheckDigit(base) {

    digits(base, 43);

    let weight = 2;
    let sum = 0;

    for (let i = base.length - 1; i >= 0; i--) {

        sum += Number(base[i]) * weight;

        weight = weight === 9
            ? 2
            : weight + 1;
    }

    const result = 11 - (sum % 11);

    return result >= 10
        ? "0"
        : String(result);
}

// =====================================
// DATA DE EMISSAO
// =====================================

function validateIssuedAt(value) {

    if (
        typeof value !== "string" ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}-03:00$/.test(value)
    ) {

        fail("NFCE_DATE_INVALID");
    }

    const timestamp = Date.parse(value);

    if (!Number.isFinite(timestamp)) {

        fail("NFCE_DATE_INVALID");
    }

    const normalized =
        new Date(timestamp - 10800000)
            .toISOString()
            .slice(0, 19) + "-03:00";

    if (normalized !== value) {

        fail("NFCE_DATE_INVALID");
    }

    return value;
}

// =====================================
// GERAR CHAVE DE ACESSO
// =====================================

function buildAccessKey({
    cnpj,
    issuedAt,
    series,
    number,
    numericCode
}) {

    digits(cnpj, 14);

    if (!isValidCnpj(cnpj)) {

        fail("NFCE_CNPJ_INVALID");
    }

    validateIssuedAt(issuedAt);

    integer(series, 0, 999);
    integer(number, 1, 999999999);

    digits(numericCode, 8);

    const base = [

        "33",

        issuedAt.slice(2, 4) +
            issuedAt.slice(5, 7),

        cnpj,

        "65",

        String(series).padStart(3, "0"),

        String(number).padStart(9, "0"),

        "1",

        numericCode

    ].join("");

    return base + calculateCheckDigit(base);
}

// =====================================
// GERAR XML EXPERIMENTAL
// =====================================

function buildOfflineNfceDraft(input) {

    if (
        !input ||
        input.environment !== "homologation" ||
        input.offlineTest !== true
    ) {

        fail("NFCE_OFFLINE_TEST_REQUIRED");
    }

    const {
        issuer,
        product,
        profile,
        issuedAt,
        series,
        number,
        numericCode,
        quantity,
        unitPriceCents
    } = input;

    if (
        issuer?.taxRegime !== 1 ||
        issuer.address?.state !== "RJ"
    ) {

        fail("NFCE_ISSUER_UNSUPPORTED");
    }

    // Suporte inicial deliberadamente limitado.
    // Estes codigos nao sao uma recomendacao
    // tributaria para produtos reais.

    // Importacao local para evitar dependencia circular.

    const {

        parseRate,

        buildContribution,

        buildIcmsGroup

    } = require("./nfceTaxGroups");

    const standardProfile =

        profile?.csosn === "102" &&

        profile.cfop === "5102" &&

        profile.pisCst === "07" &&

        profile.cofinsCst === "07" &&

        profile.pisRate === "0" &&

        profile.cofinsRate === "0";

    const historicalProfile =

        input.historicalTaxTest === true &&

        profile?.csosn === "500" &&

        profile.cfop === "5405" &&

        profile.ncm === "21050010" &&

        profile.cest === "" &&

        profile.origin === "0" &&

        profile.unit === "UN" &&

        profile.pisCst === "01" &&

        profile.cofinsCst === "01" &&

        parseRate(profile.pisRate) === 6500n &&

        parseRate(profile.cofinsRate) === 30000n;

    if (

        (!standardProfile && !historicalProfile) ||

        profile.ibsCbsCst !== "" ||

        profile.ibsCbsClass !== ""

    ) {

        fail("NFCE_TAX_PROFILE_UNSUPPORTED");
    }

    if (
        !/^[0-8]$/.test(profile.origin) ||
        !/^[A-Z0-9]{1,6}$/.test(profile.unit)
    ) {

        fail("NFCE_TAX_PROFILE_INVALID");
    }

    if (

        typeof product?.gtin !== "string" ||

        product.gtin === "" ||

        !validGtin(product.gtin)

    ) {

        fail("NFCE_GTIN_UNSUPPORTED");
    }

    digits(profile.ncm, 8);

    if (profile.cest) {

        digits(profile.cest, 7);
    }

    integer(quantity, 1, 100);
    integer(unitPriceCents, 1, 99999999);

    const totalCents =
        quantity * unitPriceCents;

    // Primeiro teste: venda sem desconto.
    // Nao utilizar esta base automaticamente
    // em operacoes de producao.

    const taxBaseCents = historicalProfile

        ? totalCents

        : 0;

    const icms = buildIcmsGroup(

        profile,

        {
            historicalTaxTest: historicalProfile
        }
    );

    const pis = buildContribution(

        "PIS",

        profile.pisCst,

        profile.pisRate,

        taxBaseCents
    );

    const cofins = buildContribution(

        "COFINS",

        profile.cofinsCst,

        profile.cofinsRate,

        taxBaseCents
    );

    const total = formatMoney(totalCents);

    const unitPrice =
        formatMoney(unitPriceCents);

    const address = issuer.address;

    if (!/^33\d{5}$/.test(address.cityCode)) {

        fail("NFCE_CITY_INVALID");
    }

    const accessKey = buildAccessKey({
        cnpj: issuer.cnpj,
        issuedAt,
        series,
        number,
        numericCode
    });

    // =================================
    // XML SEM ASSINATURA E SEM PROTOCOLO
    // =================================

    const xml = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<NFe xmlns="http://www.portalfiscal.inf.br/nfe">',
        '<infNFe Id="NFe' + accessKey + '" versao="4.00">',

        "<ide>",
        "<cUF>33</cUF>",
        "<cNF>" + numericCode + "</cNF>",
        "<natOp>VENDA</natOp>",
        "<mod>65</mod>",
        "<serie>" + series + "</serie>",
        "<nNF>" + number + "</nNF>",
        "<dhEmi>" + issuedAt + "</dhEmi>",
        "<tpNF>1</tpNF>",
        "<idDest>1</idDest>",
        "<cMunFG>" + address.cityCode + "</cMunFG>",
        "<tpImp>4</tpImp>",
        "<tpEmis>1</tpEmis>",
        "<cDV>" + accessKey.at(-1) + "</cDV>",
        "<tpAmb>2</tpAmb>",
        "<finNFe>1</finNFe>",
        "<indFinal>1</indFinal>",
        "<indPres>1</indPres>",
        "<procEmi>0</procEmi>",
        "<verProc>Eskimo-Teste-1.0</verProc>",
        "</ide>",

        "<emit>",
        "<CNPJ>" + issuer.cnpj + "</CNPJ>",
        "<xNome>" + text(issuer.legalName, 60, 2) + "</xNome>",
        "<enderEmit>",
        "<xLgr>" + text(address.street, 60, 2) + "</xLgr>",
        "<nro>" + text(address.number, 60) + "</nro>",
        "<xBairro>" + text(address.neighborhood, 60, 2) + "</xBairro>",
        "<cMun>" + address.cityCode + "</cMun>",
        "<xMun>" + text(address.city, 60, 2) + "</xMun>",
        "<UF>RJ</UF>",
        "<CEP>" + digits(address.zipCode, 8) + "</CEP>",
        "<cPais>1058</cPais>",
        "<xPais>BRASIL</xPais>",
        "</enderEmit>",
        "<IE>" + digits(issuer.stateRegistration, 8) + "</IE>",
        "<CRT>1</CRT>",
        "</emit>",

        '<det nItem="1">',
        "<prod>",
        "<cProd>" + text(product.code, 60) + "</cProd>",
        "<cEAN>" + product.gtin + "</cEAN>",
        "<xProd>" + HOMOLOGATION_DESCRIPTION + "</xProd>",
        "<NCM>" + profile.ncm + "</NCM>",

        profile.cest
            ? "<CEST>" + profile.cest + "</CEST>"
            : "",

        "<CFOP>" + profile.cfop + "</CFOP>",
        "<uCom>" + profile.unit + "</uCom>",
        "<qCom>" + quantity + ".0000</qCom>",
        "<vUnCom>" + unitPrice + "</vUnCom>",
        "<vProd>" + total + "</vProd>",
        "<cEANTrib>" + product.gtin + "</cEANTrib>",
        "<uTrib>" + profile.unit + "</uTrib>",
        "<qTrib>" + quantity + ".0000</qTrib>",
        "<vUnTrib>" + unitPrice + "</vUnTrib>",
        "<indTot>1</indTot>",
        "</prod>",

        "<imposto>",

        icms.xml,

        pis.xml,

        cofins.xml,

        "</imposto>",
        "</det>",

        "<total>",
        "<ICMSTot>",
        "<vBC>0.00</vBC>",
        "<vICMS>0.00</vICMS>",
        "<vICMSDeson>0.00</vICMSDeson>",
        "<vFCP>0.00</vFCP>",
        "<vBCST>0.00</vBCST>",
        "<vST>0.00</vST>",
        "<vFCPST>0.00</vFCPST>",
        "<vFCPSTRet>0.00</vFCPSTRet>",
        "<vProd>" + total + "</vProd>",
        "<vFrete>0.00</vFrete>",
        "<vSeg>0.00</vSeg>",
        "<vDesc>0.00</vDesc>",
        "<vII>0.00</vII>",
        "<vIPI>0.00</vIPI>",
        "<vIPIDevol>0.00</vIPIDevol>",
        "<vPIS>" + formatMoney(pis.cents) + "</vPIS>",
        "<vCOFINS>" + formatMoney(cofins.cents) + "</vCOFINS>",
        "<vOutro>0.00</vOutro>",
        "<vNF>" + total + "</vNF>",
        "</ICMSTot>",
        "</total>",

        "<transp>",
        "<modFrete>9</modFrete>",
        "</transp>",

        "<pag>",
        "<detPag>",
        "<tPag>01</tPag>",
        "<vPag>" + total + "</vPag>",
        "</detPag>",
        "</pag>",

        "</infNFe>",
        "</NFe>"

    ].filter(Boolean).join("");

    return {

        environment: "homologation",

        documentModel: 65,

        accessKey,

        totalCents,

        signed: false,

        schemaValidated: false,

        authorized: false,

        emissionEnabled: false,

        xml
    };
}

module.exports = {

    calculateCheckDigit,

    buildAccessKey,

    formatMoney,

    buildOfflineNfceDraft
};

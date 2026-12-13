"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {

    resolveProductTax,

    prepareOfflineNfceDraft

} = require("../services/fiscal/nfcePreparation");

const STORE = "111111111111111111111111";

const PRODUCT = "222222222222222222222222";

const OTHER_STORE = "333333333333333333333333";

const PROFILE =
    "11111111-1111-4111-8111-111111111111";

const SECOND_PROFILE =
    "22222222-2222-4222-8222-222222222222";

function fixture() {

    return {

        storeId: STORE,

        environment: "homologation",

        offlineTest: true,

        issuer: {

            store: STORE,

            legalName: "EMITENTE FICTICIO",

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

        configuration: {

            store: STORE,

            revision: 1,

            profiles: [

                {

                    profileId: PROFILE,

                    name: "PERFIL FICTICIO",

                    ncm: "21050010",

                    cest: "",

                    cfop: "5102",

                    csosn: "102",

                    origin: "0",

                    pisCst: "07",

                    cofinsCst: "07",

                    pisRate: "0.00",

                    cofinsRate: "0.0000",

                    unit: "UN",

                    ibsCbsCst: "",

                    ibsCbsClass: ""
                }
            ],

            categoryRules: [

                {

                    category: "TESTE",

                    profileId: PROFILE
                }
            ],

            productRules: [

                {

                    storeProductId: PRODUCT,

                    profileId: "",

                    gtin: "SEM GTIN"
                }
            ]
        },

        storeProduct: {

            _id: PRODUCT,

            store: STORE,

            available: true,

            product: {

                name: "PRODUTO FICTICIO",

                category: "TESTE"
            }
        },

        issuedAt:
            "2026-12-13T10:30:00-03:00",

        series: 1,

        number: 1,

        numericCode: "12345678",

        quantity: 2,

        unitPriceCents: 125
    };
}

test("Perfil herdado da categoria utilizado", () => {

    const result = prepareOfflineNfceDraft(

        fixture()
    );

    assert.equal(result.fiscalProfile.source, "category");

    assert.equal(result.fiscalProfile.profileId, PROFILE);

    assert.equal(result.totalCents, 250);

    assert.match(result.xml, /<vNF>2.50<\/vNF>/);
});

test("Perfil individual prevalece sobre categoria", () => {

    const input = fixture();

    input.configuration.profiles.push({

        ...input.configuration.profiles[0],

        profileId: SECOND_PROFILE,

        name: "PERFIL INDIVIDUAL FICTICIO"
    });

    input.configuration.productRules[0].profileId =
        SECOND_PROFILE;

    const result = prepareOfflineNfceDraft(input);

    assert.equal(result.fiscalProfile.source, "individual");

    assert.equal(

        result.fiscalProfile.profileId,

        SECOND_PROFILE
    );
});

test("GTIN valido incorporado ao XML", () => {

    const input = fixture();

    input.configuration.productRules[0].gtin =
        "12345670";

    const result = prepareOfflineNfceDraft(input);

    assert.match(result.xml, /<cEAN>12345670<\/cEAN>/);

    assert.match(result.xml, /<cEANTrib>12345670<\/cEANTrib>/);
});

test("Produto sem GTIN explicitamente identificado", () => {

    const result = prepareOfflineNfceDraft(fixture());

    assert.match(result.xml, /<cEAN>SEM GTIN<\/cEAN>/);

    assert.match(result.xml, /<cEANTrib>SEM GTIN<\/cEANTrib>/);
});

test("GTIN vazio nao recebe valor automatico", () => {

    const input = fixture();

    input.configuration.productRules[0].gtin = "";

    assert.throws(

        () => prepareOfflineNfceDraft(input),

        { code: "NFCE_PREPARATION_GTIN_REQUIRED" }
    );
});

test("GTIN com digito incorreto rejeitado", () => {

    const input = fixture();

    input.configuration.productRules[0].gtin =
        "12345671";

    assert.throws(

        () => prepareOfflineNfceDraft(input),

        { code: "NFCE_PREPARATION_GTIN_REQUIRED" }
    );
});

test("Produto de outra unidade rejeitado", () => {

    const input = fixture();

    input.storeProduct.store = OTHER_STORE;

    assert.throws(

        () => prepareOfflineNfceDraft(input),

        { code: "NFCE_PREPARATION_STORE_MISMATCH" }
    );
});

test("Emitente de outra unidade rejeitado", () => {

    const input = fixture();

    input.issuer.store = OTHER_STORE;

    assert.throws(

        () => prepareOfflineNfceDraft(input),

        { code: "NFCE_PREPARATION_STORE_MISMATCH" }
    );
});

test("Configuracao de outra unidade rejeitada", () => {

    const input = fixture();

    input.configuration.store = OTHER_STORE;

    assert.throws(

        () => prepareOfflineNfceDraft(input),

        { code: "NFCE_PREPARATION_STORE_MISMATCH" }
    );
});

test("Produto sem perfil tributario rejeitado", () => {

    const input = fixture();

    input.configuration.categoryRules = [];

    assert.throws(

        () => prepareOfflineNfceDraft(input),

        { code: "NFCE_PREPARATION_PROFILE_MISSING" }
    );
});

test("Configuracao tributaria nao cadastrada rejeitada", () => {

    const input = fixture();

    input.configuration = null;

    assert.throws(

        () => prepareOfflineNfceDraft(input),

        { code: "NFCE_PREPARATION_DATA_MISSING" }
    );
});

test("Produto indisponivel rejeitado", () => {

    const input = fixture();

    input.storeProduct.available = false;

    assert.throws(

        () => prepareOfflineNfceDraft(input),

        { code: "NFCE_PREPARATION_PRODUCT_UNAVAILABLE" }
    );
});

test("NCM ausente nao recebe valor padrao", () => {

    const input = fixture();

    input.configuration.profiles[0].ncm = "";

    assert.throws(

        () => prepareOfflineNfceDraft(input),

        { code: "NFCE_PREPARATION_PROFILE_INCOMPLETE" }
    );
});

test("Aliquotas invalidas rejeitadas", () => {

    const input = fixture();

    input.configuration.profiles[0].pisRate = "101";

    assert.throws(

        () => prepareOfflineNfceDraft(input),

        { code: "NFCE_PREPARATION_PROFILE_INVALID" }
    );
});

test("Aliquotas zero normalizadas sem alterar cadastro", () => {

    const input = fixture();

    const result = resolveProductTax(input);

    assert.equal(result.profile.pisRate, "0");

    assert.equal(result.profile.cofinsRate, "0");

    assert.equal(

        input.configuration.profiles[0].pisRate,

        "0.00"
    );
});

test("Perfil nao suportado nao recebe substituicao automatica", () => {

    const input = fixture();

    input.configuration.profiles[0].csosn = "500";

    assert.throws(

        () => prepareOfflineNfceDraft(input),

        { code: "NFCE_TAX_PROFILE_UNSUPPORTED" }
    );
});

test("Producao permanece bloqueada", () => {

    const input = fixture();

    input.environment = "production";

    assert.throws(

        () => prepareOfflineNfceDraft(input),

        { code: "NFCE_PREPARATION_OFFLINE_REQUIRED" }
    );
});

test("Rascunho nao reserva numeracao nem autoriza emissao", () => {

    const result = prepareOfflineNfceDraft(fixture());

    assert.equal(result.numberReserved, false);

    assert.equal(result.persisted, false);

    assert.equal(result.transmitted, false);

    assert.equal(result.authorized, false);

    assert.equal(result.emissionEnabled, false);
});


// =====================================
// PERFIL HISTORICO - SOMENTE TESTES
// =====================================

function historicalFixture() {

    const input = fixture();

    Object.assign(

        input.configuration.profiles[0],

        {

            ncm: "21050010",

            cest: "",

            cfop: "5405",

            csosn: "500",

            origin: "0",

            pisCst: "01",

            pisRate: "0.6500",

            cofinsCst: "01",

            cofinsRate: "3.0000",

            unit: "UN"
        }
    );

    input.quantity = 1;

    input.unitPriceCents = 700;

    input.historicalTaxTest = true;

    return input;
}

test("Perfil historico gera ICMS-ST esperado", () => {

    const result =
        prepareOfflineNfceDraft(
            historicalFixture()
        );

    assert.match(
        result.xml,
        /<ICMSSN500>/
    );

    assert.match(
        result.xml,
        /<CFOP>5405<\/CFOP>/
    );

    assert.match(
        result.xml,
        /<vBCSTRet>0.00<\/vBCSTRet>/
    );

    assert.match(
        result.xml,
        /<vICMSSTRet>0.00<\/vICMSSTRet>/
    );
});

test("PIS e COFINS reproduzem exemplo historico", () => {

    const result =
        prepareOfflineNfceDraft(
            historicalFixture()
        );

    assert.equal(
        result.totalCents,
        700
    );

    assert.match(

        result.xml,

        /<PISAliq><CST>01<\/CST><vBC>7.00<\/vBC><pPIS>0.6500<\/pPIS><vPIS>0.05<\/vPIS>/
    );

    assert.match(

        result.xml,

        /<COFINSAliq><CST>01<\/CST><vBC>7.00<\/vBC><pCOFINS>3.0000<\/pCOFINS><vCOFINS>0.21<\/vCOFINS>/
    );

    assert.equal(

        (result.xml.match(
            /<vPIS>0.05<\/vPIS>/g
        ) || []).length,

        2
    );

    assert.equal(

        (result.xml.match(
            /<vCOFINS>0.21<\/vCOFINS>/g
        ) || []).length,

        2
    );

    assert.match(
        result.xml,
        /<vNF>7.00<\/vNF>/
    );
});

test("Perfil historico exige autorizacao explicita de teste", () => {

    const input = historicalFixture();

    delete input.historicalTaxTest;

    assert.throws(

        () => prepareOfflineNfceDraft(input),

        { code: "NFCE_TAX_PROFILE_UNSUPPORTED" }
    );
});

test("Aliquota historica divergente bloqueada", () => {

    const input = historicalFixture();

    input.configuration.profiles[0].pisRate =
        "1.00";

    assert.throws(

        () => prepareOfflineNfceDraft(input),

        { code: "NFCE_TAX_PROFILE_UNSUPPORTED" }
    );
});

test("Perfil historico nao autoriza emissao", () => {

    const result =
        prepareOfflineNfceDraft(
            historicalFixture()
        );

    assert.equal(result.authorized, false);

    assert.equal(result.transmitted, false);

    assert.equal(result.emissionEnabled, false);
});


// =====================================
// PREPARACAO DE VENDA COMPLETA
// =====================================

const { prepareOfflineNfceBasket } =
    require("../services/fiscal/nfcePreparation");

const { paymentsMatch } =
    require("../services/fiscal/nfceBasketIntegrity");

function completeSaleFixture() {

    const input = fixture();

    const firstId = String(input.storeProduct._id);

    const secondId = firstId === "dddddddddddddddddddddddd"

        ? "eeeeeeeeeeeeeeeeeeeeeeee"

        : "dddddddddddddddddddddddd";

    const second = {

        ...input.storeProduct,

        _id: secondId,

        product: {

            ...input.storeProduct.product,

            name: "SEGUNDO PRODUTO"
        }
    };

    const firstRule =
        input.configuration.productRules.find(
            item => item.storeProductId === firstId
        );

    input.configuration.productRules = [

        ...input.configuration.productRules.filter(
            item => item.storeProductId !== firstId
        ),

        {

            storeProductId: firstId,

            profileId: firstRule?.profileId || "",

            gtin: "SEM GTIN"
        },

        {

            storeProductId: secondId,

            profileId: firstRule?.profileId || "",

            gtin: "SEM GTIN"
        }
    ];

    return {

        ...input,

        storeProducts: [input.storeProduct, second],

        items: [

            {

                storeProductId: firstId,

                quantity: 2,

                unitPriceCents: 700,

                discountCents: 100
            },

            {

                storeProductId: secondId,

                quantity: 1,

                unitPriceCents: 1000
            }
        ],

        payments: [

            {

                type: "cash",

                amountCents: 1000
            },

            {

                type: "debit",

                amountCents: 1300,

                integration: "non_integrated"
            }
        ]
    };
}

test("Venda completa resolve tributacao de todos os produtos", () => {

    const result =
        prepareOfflineNfceBasket(completeSaleFixture());

    assert.equal(result.itemCount, 2);

    assert.equal(result.totalCents, 2300);

    assert.equal(result.fiscalProfiles.length, 2);

    assert.equal(result.persisted, false);

    assert.equal(result.emissionEnabled, false);
});

test("Produto ausente do catalogo impede venda fiscal", () => {

    const input = completeSaleFixture();

    input.storeProducts.pop();

    assert.throws(

        () => prepareOfflineNfceBasket(input),

        { code: "NFCE_PREPARATION_PRODUCT_NOT_FOUND" }
    );
});

test("Pagamentos combinados conferem com XML original", () => {

    const result =
        prepareOfflineNfceBasket(completeSaleFixture());

    assert.equal(
        paymentsMatch(result.xml, result.xml),
        true
    );
});

test("Alteracao de pagamento sem alterar total rejeitada", () => {

    const result =
        prepareOfflineNfceBasket(completeSaleFixture());

    const modified = result.xml

        .replace("<vPag>10.00</vPag>", "<vPag>11.00</vPag>")

        .replace("<vPag>13.00</vPag>", "<vPag>12.00</vPag>");

    assert.equal(
        paymentsMatch(result.xml, modified),
        false
    );
});


test("Preparacao preserva CPF solicitado", () => {

    const input = completeSaleFixture();

    input.recipientCpf = "12345678909";

    const result = prepareOfflineNfceBasket(input);

    assert.match(

        result.xml,

        /<CPF>12345678909<\/CPF>/
    );
});

test("Remocao do CPF do XML rejeitada", () => {

    const input = completeSaleFixture();

    input.recipientCpf = "12345678909";

    const result = prepareOfflineNfceBasket(input);

    const modified = result.xml.replace(

        /<dest>[\s\S]*?<\/dest>/,

        ""
    );

    assert.equal(

        paymentsMatch(result.xml, modified),

        false
    );
});

test("Alteracao do CPF do XML rejeitada", () => {

    const input = completeSaleFixture();

    input.recipientCpf = "12345678909";

    const result = prepareOfflineNfceBasket(input);

    const modified = result.xml.replace(

        "<CPF>12345678909</CPF>",

        "<CPF>52998224725</CPF>"
    );

    assert.equal(

        paymentsMatch(result.xml, modified),

        false
    );
});


function completeDeliveryPreparationFixture() {

    const input = completeSaleFixture();

    input.historicalTaxTest = true;
    input.experimentalDeliveryTest = true;

    input.delivery = {

        recipientCpf: "12345678909",

        deliveryFeeCents: 1810,
        serviceFeeCents: 200,

        address: {
            street: "RUA DE TESTE",
            number: "100",
            neighborhood: "CENTRO",
            city: "Rio de Janeiro",
            cityCode: "3304557",
            state: "RJ",
            zipCode: "20000000"
        },

        carrier: {
            cnpj: "11222333000181",
            name: "TRANSPORTADOR FICTICIO"
        }
    };

    input.payments = [{
        type: "cash",
        amountCents: 4310
    }];

    return input;
}

test("Preparacao fiscal seleciona gerador de delivery", () => {

    const result = prepareOfflineNfceBasket(
        completeDeliveryPreparationFixture()
    );

    assert.equal(result.totalCents, 4310);
    assert.equal(result.itemCount, 2);

    assert.match(
        result.xml,
        /<indPres>4<\/indPres>/
    );

    assert.match(
        result.xml,
        /<enderDest>/
    );

    assert.equal(result.emissionEnabled, false);
});

test("Preparacao de delivery exige modo experimental", () => {

    const input =
        completeDeliveryPreparationFixture();

    input.experimentalDeliveryTest = false;

    assert.throws(
        () => prepareOfflineNfceBasket(input),

        { code: "NFCE_DELIVERY_TEST_REQUIRED" }
    );
});

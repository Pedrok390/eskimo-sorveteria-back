"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
    buildOfflineNfceDraft,
    calculateCheckDigit,
    buildAccessKey,
    formatMoney
} = require("../services/fiscal/nfceDraft");

// =====================================
// DADOS EXCLUSIVAMENTE SINTETICOS
// =====================================

function fixture() {

    return {

        environment: "homologation",

        offlineTest: true,

        issuer: {

            legalName: "EMITENTE FICTICIO & TESTE",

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

        product: {

            code: "PRODUTO-TESTE-001",

            gtin: "SEM GTIN"
        },

        profile: {

            ncm: "21050010",

            cest: "",

            cfop: "5102",

            csosn: "102",

            origin: "0",

            pisCst: "07",

            cofinsCst: "07",

            pisRate: "0",

            cofinsRate: "0",

            unit: "UN",

            ibsCbsCst: "",

            ibsCbsClass: ""
        },

        issuedAt: "2026-12-13T10:30:00-03:00",

        series: 1,

        number: 1,

        numericCode: "12345678",

        quantity: 2,

        unitPriceCents: 125
    };
}

test("Rascunho gerado exclusivamente em homologacao", () => {

    const result = buildOfflineNfceDraft(fixture());

    assert.equal(result.environment, "homologation");

    assert.equal(result.documentModel, 65);

    assert.match(result.xml, /<tpAmb>2<\/tpAmb>/);

    assert.match(result.xml, /<mod>65<\/mod>/);

    assert.equal(result.authorized, false);

    assert.equal(result.signed, false);

    assert.equal(result.schemaValidated, false);

    assert.equal(result.emissionEnabled, false);
});

test("Chave de acesso possui 44 digitos", () => {

    const result = buildOfflineNfceDraft(fixture());

    assert.match(result.accessKey, /^\d{44}$/);

    assert.equal(
        result.accessKey.slice(0, 6),
        "332612"
    );

    assert.equal(
        result.accessKey.slice(20, 22),
        "65"
    );

    assert.equal(

        result.accessKey.at(-1),

        calculateCheckDigit(
            result.accessKey.slice(0, 43)
        )
    );
});

test("Chave permanece deterministica para os mesmos dados", () => {

    const input = fixture();

    const data = {

        ...input,

        cnpj: input.issuer.cnpj
    };

    assert.equal(

        buildAccessKey(data),

        buildAccessKey(data)
    );
});

test("Valores monetarios calculados em centavos", () => {

    const result = buildOfflineNfceDraft(fixture());

    assert.equal(result.totalCents, 250);

    assert.match(result.xml, /<vNF>2.50<\/vNF>/);

    assert.match(result.xml, /<vPag>2.50<\/vPag>/);

    assert.equal(formatMoney(1), "0.01");

    assert.equal(formatMoney(2850), "28.50");
});

test("Caracteres especiais escapados no XML", () => {

    const result = buildOfflineNfceDraft(fixture());

    assert.match(result.xml, /FICTICIO &amp; TESTE/);
});

test("Descricao oficial do primeiro item de homologacao", () => {

    const result = buildOfflineNfceDraft(fixture());

    assert.match(

        result.xml,

        /NOTA FISCAL EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL/
    );
});

test("Producao rejeitada", () => {

    const input = fixture();

    input.environment = "production";

    assert.throws(

        () => buildOfflineNfceDraft(input),

        { code: "NFCE_OFFLINE_TEST_REQUIRED" }
    );
});

test("Modo de teste obrigatorio", () => {

    const input = fixture();

    input.offlineTest = false;

    assert.throws(

        () => buildOfflineNfceDraft(input),

        { code: "NFCE_OFFLINE_TEST_REQUIRED" }
    );
});

test("Perfil tributario ausente rejeitado", () => {

    const input = fixture();

    delete input.profile;

    assert.throws(

        () => buildOfflineNfceDraft(input),

        { code: "NFCE_TAX_PROFILE_UNSUPPORTED" }
    );
});

test("Perfil tributario nao implementado rejeitado", () => {

    const input = fixture();

    input.profile.csosn = "500";

    assert.throws(

        () => buildOfflineNfceDraft(input),

        { code: "NFCE_TAX_PROFILE_UNSUPPORTED" }
    );
});

test("CNPJ invalido rejeitado", () => {

    const input = fixture();

    input.issuer.cnpj = "00000000000000";

    assert.throws(

        () => buildOfflineNfceDraft(input),

        { code: "NFCE_CNPJ_INVALID" }
    );
});

test("Data inexistente rejeitada", () => {

    const input = fixture();

    input.issuedAt = "2026-02-30T10:30:00-03:00";

    assert.throws(

        () => buildOfflineNfceDraft(input),

        { code: "NFCE_DATE_INVALID" }
    );
});

test("Quantidade fracionaria rejeitada nesta versao", () => {

    const input = fixture();

    input.quantity = 1.5;

    assert.throws(

        () => buildOfflineNfceDraft(input),

        { code: "NFCE_NUMBER_INVALID" }
    );
});

test("Preco negativo rejeitado", () => {

    const input = fixture();

    input.unitPriceCents = -100;

    assert.throws(

        () => buildOfflineNfceDraft(input),

        { code: "NFCE_NUMBER_INVALID" }
    );
});

test("XML nao possui assinatura ou protocolo de autorizacao", () => {

    const result = buildOfflineNfceDraft(fixture());

    assert.doesNotMatch(

        result.xml,

        /<(Signature|protNFe|nfeProc)\b/
    );
});


// =====================================
// NFC-E COM MULTIPLOS PRODUTOS
// =====================================

const { buildOfflineNfceBasket } =
    require("../services/fiscal/nfceBasket");

function basketFixture() {

    const original = fixture();

    return {

        ...original,

        historicalTaxTest: true,

        items: [

            {

                product: {

                    ...original.product,

                    name: "PICOLE CHOCOTINE"
                },

                profile: {

                    ...original.profile,

                    cfop: "5405",

                    csosn: "500",

                    pisCst: "01",

                    pisRate: "0.6500",

                    cofinsCst: "01",

                    cofinsRate: "3.0000"
                },

                quantity: 2,

                unitPriceCents: 700,

                discountCents: 100
            },

            {

                product: {

                    ...original.product,

                    code: "PRODUTO-TESTE-002",

                    name: "SORVETE & ACAI"
                },

                profile: {

                    ...original.profile
                },

                quantity: 1,

                unitPriceCents: 1000,

                discountCents: 0
            }
        ],

        payments: [

            {

                type: "cash",

                amountCents: 2300
            }
        ]
    };
}

test("Cesta fiscal gera dois produtos", () => {

    const result =
        buildOfflineNfceBasket(basketFixture());

    assert.equal(result.itemCount, 2);

    assert.match(result.xml, /<det nItem="1">/);

    assert.match(result.xml, /<det nItem="2">/);

    assert.match(

        result.xml,

        /<xProd>SORVETE &amp; ACAI<\/xProd>/
    );
});

test("Desconto e total da cesta corretos", () => {

    const result =
        buildOfflineNfceBasket(basketFixture());

    assert.equal(result.grossCents, 2400);

    assert.equal(result.discountCents, 100);

    assert.equal(result.totalCents, 2300);

    assert.match(result.xml, /<vNF>23.00<\/vNF>/);
});

test("Tributos calculados por item com desconto", () => {

    const result =
        buildOfflineNfceBasket(basketFixture());

    assert.equal(result.pisCents, 8);

    assert.equal(result.cofinsCents, 39);

    assert.match(

        result.xml,

        /<vBC>13.00<\/vBC>/
    );
});

test("Perfis diferentes preservados na mesma nota", () => {

    const result =
        buildOfflineNfceBasket(basketFixture());

    assert.match(result.xml, /<ICMSSN500>/);

    assert.match(result.xml, /<ICMSSN102>/);
});

test("Pagamento combinado em dinheiro e debito", () => {

    const input = basketFixture();

    input.payments = [

        {

            type: "cash",

            amountCents: 1000
        },

        {

            type: "debit",

            amountCents: 1300,

            integration: "non_integrated"
        }
    ];

    const result = buildOfflineNfceBasket(input);

    assert.equal(result.paidCents, 2300);

    assert.equal(result.changeCents, 0);

    assert.match(result.xml, /<tPag>01<\/tPag>/);

    assert.match(result.xml, /<tPag>04<\/tPag>/);

    assert.match(

        result.xml,

        /<tpIntegra>2<\/tpIntegra>/
    );
});

test("Troco em dinheiro calculado corretamente", () => {

    const input = basketFixture();

    input.payments[0].amountCents = 2500;

    const result = buildOfflineNfceBasket(input);

    assert.equal(result.changeCents, 200);

    assert.match(

        result.xml,

        /<vTroco>2.00<\/vTroco>/
    );
});

test("Pagamento insuficiente bloqueado", () => {

    const input = basketFixture();

    input.payments[0].amountCents = 2200;

    assert.throws(

        () => buildOfflineNfceBasket(input),

        { code: "NFCE_BASKET_PAYMENT_INSUFFICIENT" }
    );
});

test("Troco sem dinheiro bloqueado", () => {

    const input = basketFixture();

    input.payments = [

        {

            type: "credit",

            amountCents: 2500,

            integration: "non_integrated"
        }
    ];

    assert.throws(

        () => buildOfflineNfceBasket(input),

        { code: "NFCE_BASKET_CHANGE_INVALID" }
    );
});

test("Pix dinamico possui codigo e dados integrados", () => {

    const input = basketFixture();

    input.payments = [

        {

            type: "pix_dynamic",

            amountCents: 2300,

            integration: "integrated",

            acquirerCnpj: "11222333000181",

            authorization: "TESTE-001"
        }
    ];

    const result = buildOfflineNfceBasket(input);

    assert.match(result.xml, /<tPag>17<\/tPag>/);

    assert.match(

        result.xml,

        /<cAut>TESTE-001<\/cAut>/
    );
});

test("Pix estatico possui codigo especifico", () => {

    const input = basketFixture();

    input.payments = [

        {

            type: "pix_static",

            amountCents: 2300
        }
    ];

    const result = buildOfflineNfceBasket(input);

    assert.match(result.xml, /<tPag>20<\/tPag>/);
});

test("Desconto superior ao produto bloqueado", () => {

    const input = basketFixture();

    input.items[0].discountCents = 1500;

    assert.throws(

        () => buildOfflineNfceBasket(input),

        { code: "NFCE_BASKET_DISCOUNT_INVALID" }
    );
});

test("Pagamento integrado sem credenciadora bloqueado", () => {

    const input = basketFixture();

    input.payments = [

        {

            type: "credit",

            amountCents: 2300,

            integration: "integrated"
        }
    ];

    assert.throws(

        () => buildOfflineNfceBasket(input),

        { code: "NFCE_BASKET_ACQUIRER_INVALID" }
    );
});

test("Cesta fiscal permanece bloqueada em producao", () => {

    const input = basketFixture();

    input.environment = "production";

    assert.throws(

        () => buildOfflineNfceBasket(input),

        { code: "NFCE_OFFLINE_TEST_REQUIRED" }
    );
});


test("CPF valido incluido no destinatario fiscal", () => {

    const input = basketFixture();

    input.recipientCpf = "123.456.789-09";

    const result = buildOfflineNfceBasket(input);

    assert.match(

        result.xml,

        /<dest><CPF>12345678909<\/CPF><indIEDest>9<\/indIEDest><\/dest>/
    );

    assert.equal(result.totalCents, 2300);
});

test("NFC-e sem CPF permanece inalterada", () => {

    const input = basketFixture();

    const original = buildOfflineNfceBasket(input);

    input.recipientCpf = null;

    const anonymous = buildOfflineNfceBasket(input);

    assert.equal(anonymous.xml, original.xml);
});

test("CPF invalido bloqueia geracao fiscal", () => {

    const input = basketFixture();

    input.recipientCpf = "11111111111";

    assert.throws(

        () => buildOfflineNfceBasket(input),

        { code: "NFCE_RECIPIENT_CPF_INVALID" }
    );
});

test("CPF com digito verificador incorreto rejeitado", () => {

    const input = basketFixture();

    input.recipientCpf = "12345678900";

    assert.throws(

        () => buildOfflineNfceBasket(input),

        { code: "NFCE_RECIPIENT_CPF_INVALID" }
    );
});


for (const [type, code] of [
    ["food_voucher", "10"],
    ["meal_voucher", "11"],
    ["gift_voucher", "12"]
]) {
    test("Classificacao fiscal " + type, () => {
        const input = basketFixture();

        input.payments = [{
            type,
            amountCents: 2300
        }];

        const result = buildOfflineNfceBasket(input);

        assert.ok(
            result.xml.includes(
                "<tPag>" + code + "</tPag>"
            )
        );

        assert.equal(result.totalCents, 2300);
    });
}

test("Pix dinamico manual nao inventa autorizacao", () => {
    const input = basketFixture();

    input.payments = [{
        type: "pix_dynamic",
        amountCents: 2300,
        integration: "non_integrated"
    }];

    const result = buildOfflineNfceBasket(input);

    assert.match(result.xml, /<tPag>17<\/tPag>/);

    assert.match(
        result.xml,
        /<tpIntegra>2<\/tpIntegra>/
    );

    assert.doesNotMatch(
        result.xml,
        /<cAut>/
    );
});


test("Acrescimo por item integra total fiscal", () => {
    const input = basketFixture();

    input.items[0].surchargeCents = 50;

    input.payments[0].amountCents = 2350;

    const result = buildOfflineNfceBasket(input);

    assert.equal(result.totalCents, 2350);
    assert.equal(result.surchargeCents, 50);

    assert.match(
        result.xml,
        /<vOutro>0.50<\/vOutro><indTot>1/
    );

    assert.match(
        result.xml,
        /<vNF>23.50<\/vNF>/
    );
});

test("Acrescimo sem autorizacao experimental bloqueado", () => {
    const input = basketFixture();

    input.historicalTaxTest = false;

    input.items[0].profile = {
        ...input.items[1].profile
    };

    input.items[0].surchargeCents = 50;

    input.payments[0].amountCents = 2350;

    assert.throws(
        () => buildOfflineNfceBasket(input),

        { code: "NFCE_BASKET_SURCHARGE_TEST_REQUIRED" }
    );
});


const {

    buildOfflineDeliveryDraft,

    allocateDeliveryCosts

} = require("../services/fiscal/nfceDeliveryDraft");

function deliveryFixture() {

    const input = basketFixture();

    input.experimentalDeliveryTest = true;

    input.historicalTaxTest = true;

    input.delivery = {

        recipientCpf: "12345678909",

        deliveryFeeCents: 1810,

        serviceFeeCents: 200,

        address: {

            street: "Rua de Teste",

            number: "100",

            neighborhood: "Centro",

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

test("Delivery possui identificacao fiscal propria", () => {

    const result =
        buildOfflineDeliveryDraft(deliveryFixture());

    assert.match(
        result.xml,
        /<indPres>4<\/indPres>/
    );

    assert.match(
        result.xml,
        /<indIntermed>0<\/indIntermed>/
    );
});

test("Delivery possui CPF e endereco completos", () => {

    const result =
        buildOfflineDeliveryDraft(deliveryFixture());

    assert.match(
        result.xml,
        /<CPF>12345678909<\/CPF>/
    );

    assert.match(
        result.xml,
        /<enderDest>/
    );

    assert.match(
        result.xml,
        /<cMun>3304557<\/cMun>/
    );
});

test("Transportador identificado separadamente", () => {

    const result =
        buildOfflineDeliveryDraft(deliveryFixture());

    assert.match(
        result.xml,
        /<modFrete>0<\/modFrete><transporta>/
    );

    assert.match(
        result.xml,
        /<transporta><CNPJ>11222333000181<\/CNPJ>/
    );
});

test("Frete e taxa de servico totalizados separadamente", () => {

    const result =
        buildOfflineDeliveryDraft(deliveryFixture());

    const totals = result.xml.match(
        /<ICMSTot>[\s\S]*?<\/ICMSTot>/
    )[0];

    assert.match(
        totals,
        /<vFrete>18\.10<\/vFrete>/
    );

    assert.match(
        totals,
        /<vOutro>2\.00<\/vOutro>/
    );

    assert.match(
        totals,
        /<vNF>43\.10<\/vNF>/
    );

    assert.equal(result.totalCents, 4310);
});

test("Rateio do frete e taxa preserva todos os centavos", () => {

    const allocation = allocateDeliveryCosts(

        [

            { quantity: 1, unitPriceCents: 100 },

            { quantity: 1, unitPriceCents: 200 },

            { quantity: 1, unitPriceCents: 300 }
        ],

        1810,

        101
    );

    assert.equal(

        allocation.freight.reduce(
            (sum, value) => sum + value,
            0
        ),

        1810
    );

    assert.equal(

        allocation.other.reduce(
            (sum, value) => sum + value,
            0
        ),

        101
    );
});

test("Delivery sem CPF bloqueado", () => {

    const input = deliveryFixture();

    input.delivery.recipientCpf = null;

    assert.throws(

        () => buildOfflineDeliveryDraft(input),

        { code: "NFCE_DELIVERY_RECIPIENT_REQUIRED" }
    );
});

test("Delivery sem endereco bloqueado", () => {

    const input = deliveryFixture();

    input.delivery.address = null;

    assert.throws(

        () => buildOfflineDeliveryDraft(input),

        { code: "NFCE_DELIVERY_ADDRESS_REQUIRED" }
    );
});

test("Delivery sem transportador bloqueado", () => {

    const input = deliveryFixture();

    input.delivery.carrier = null;

    assert.throws(

        () => buildOfflineDeliveryDraft(input),

        { code: "NFCE_DELIVERY_CARRIER_REQUIRED" }
    );
});

test("Delivery para municipio nao implementado bloqueado", () => {

    const input = deliveryFixture();

    input.delivery.address.cityCode = "3304904";

    assert.throws(

        () => buildOfflineDeliveryDraft(input),

        { code: "NFCE_DELIVERY_ADDRESS_UNSUPPORTED" }
    );
});

test("Delivery permanece experimental e nao autorizado", () => {

    const result =
        buildOfflineDeliveryDraft(deliveryFixture());

    assert.equal(result.signed, false);
    assert.equal(result.schemaValidated, false);
    assert.equal(result.authorized, false);
    assert.equal(result.transmitted, false);
    assert.equal(result.emissionEnabled, false);
});

test("Delivery sem autorizacao experimental rejeitado", () => {

    const input = deliveryFixture();

    input.experimentalDeliveryTest = false;

    assert.throws(

        () => buildOfflineDeliveryDraft(input),

        { code: "NFCE_DELIVERY_TEST_REQUIRED" }
    );
});


test("Integridade do XML de delivery confirmada", () => {

    const { paymentsMatch } =
        require("../services/fiscal/nfceBasketIntegrity");

    const result =
        buildOfflineDeliveryDraft(deliveryFixture());

    assert.equal(
        paymentsMatch(result.xml, result.xml),
        true
    );
});

test("Alteracao do endereco de entrega rejeitada", () => {

    const {
        paymentsMatch,
        paymentSummary
    } = require("../services/fiscal/nfceBasketIntegrity");

    const result =
        buildOfflineDeliveryDraft(deliveryFixture());

    const before = paymentSummary(result.xml);

    assert.equal(
        before.delivery.address.zipCode,
        "20000000"
    );

    // Alterar exclusivamente o endereco do destinatario.

    const addresses = [
        ...result.xml.matchAll(
            /<enderDest>[\s\S]*?<\/enderDest>/g
        )
    ];

    assert.equal(addresses.length, 1);

    const originalAddress = addresses[0][0];

    const modifiedAddress = originalAddress.replace(
        "<CEP>20000000</CEP>",
        "<CEP>20000001</CEP>"
    );

    assert.notEqual(modifiedAddress, originalAddress);

    const modified = result.xml.replace(
        originalAddress,
        () => modifiedAddress
    );

    const after = paymentSummary(modified);

    assert.equal(
        after.delivery.address.zipCode,
        "20000001"
    );

    assert.equal(
        paymentsMatch(result.xml, modified),
        false
    );
});

test("Alteracao do transportador rejeitada", () => {

    const { paymentsMatch } =
        require("../services/fiscal/nfceBasketIntegrity");

    const result =
        buildOfflineDeliveryDraft(deliveryFixture());

    const modified = result.xml.replace(
        "TRANSPORTADOR FICTICIO",
        "OUTRO TRANSPORTADOR"
    );

    assert.notEqual(modified, result.xml);

    assert.equal(
        paymentsMatch(result.xml, modified),
        false
    );
});

test("Alteracao do rateio do frete rejeitada", () => {

    const { paymentsMatch } =
        require("../services/fiscal/nfceBasketIntegrity");

    const result =
        buildOfflineDeliveryDraft(deliveryFixture());

    const modified = result.xml.replace(
        /<vFrete>\d+\.\d{2}<\/vFrete>/,
        "<vFrete>0.01</vFrete>"
    );

    assert.notEqual(modified, result.xml);

    assert.equal(
        paymentsMatch(result.xml, modified),
        false
    );
});

test("Delivery nao pode ser convertido em venda presencial", () => {

    const { paymentsMatch } =
        require("../services/fiscal/nfceBasketIntegrity");

    const result =
        buildOfflineDeliveryDraft(deliveryFixture());

    const modified = result.xml.replace(
        "<indPres>4</indPres>",
        "<indPres>1</indPres>"
    );

    assert.equal(
        paymentsMatch(result.xml, modified),
        false
    );
});


// =====================================
// CONTINGENCIA OFFLINE EXPERIMENTAL
// =====================================

const {

    buildExperimentalContingency,

    buildContingencyAccessKey

} = require("../services/fiscal/nfceContingency");

function contingencyFixture() {

    const basket =
        basketFixture();

    return {

        basket,

        context: {

            environment: "homologation",

            experimentalContingencyTest: true,

            simulation: true,

            normalTransmissionState:
                "never_submitted",

            numberState:
                "unused_test_number",

            reason: "sefaz_unavailable",

            startedAt: basket.issuedAt,

            justification:

                "Indisponibilidade tecnica simulada da SEFAZ"
        }
    };
}

test("Contingencia gera NFC-e com tipo de emissao 9", () => {

    const result =
        buildExperimentalContingency(
            contingencyFixture()
        );

    assert.equal(result.emissionType, 9);

    assert.equal(result.accessKey[34], "9");

    assert.match(

        result.xml,

        /<tpEmis>9<\/tpEmis>/
    );
});

test("Chave de contingencia preserva numero e serie", () => {

    const input =
        contingencyFixture();

    const normal =
        buildOfflineNfceBasket(input.basket);

    const contingency =
        buildExperimentalContingency(input);

    assert.equal(

        contingency.accessKey.slice(0, 34),

        normal.accessKey.slice(0, 34)
    );

    assert.equal(

        contingency.accessKey.slice(35, 43),

        normal.accessKey.slice(35, 43)
    );

    assert.equal(

        contingency.accessKey[43],

        calculateCheckDigit(
            contingency.accessKey.slice(0, 43)
        )
    );

    assert.notEqual(

        normal.accessKey,

        contingency.accessKey
    );
});

test("Chave invalida nao pode gerar chave de contingencia", () => {

    assert.throws(

        () => buildContingencyAccessKey(
            "0".repeat(44)
        ),

        { code: "NFCE_CONTINGENCY_KEY_INVALID" }
    );
});

test("Data e justificativa integram XML", () => {

    const input =
        contingencyFixture();

    const result =
        buildExperimentalContingency(input);

    assert.ok(

        result.xml.includes(

            "<dhCont>" +

            input.context.startedAt +

            "</dhCont>"
        )
    );

    assert.ok(

        result.xml.includes(

            "<xJust>" +

            input.context.justification +

            "</xJust>"
        )
    );
});

test("Contingencia preserva produtos e valores originais", () => {

    const input =
        contingencyFixture();

    const normal =
        buildOfflineNfceBasket(input.basket);

    const result =
        buildExperimentalContingency(input);

    for (const field of [

        "itemCount",

        "grossCents",

        "discountCents",

        "surchargeCents",

        "totalCents",

        "pisCents",

        "cofinsCents",

        "paidCents",

        "changeCents"

    ]) {

        assert.equal(

            result[field],

            normal[field]
        );
    }

    // Todo o conteudo posterior ao ide
    // deve permanecer exatamente igual.

    assert.equal(

        result.xml.split("</ide>")[1],

        normal.xml.split("</ide>")[1]
    );
});

test("Justificativa com caracteres especiais preservada", () => {

    const input =
        contingencyFixture();

    input.context.justification =

        "Falha simulada entre servicos A & B <teste>";

    const result =
        buildExperimentalContingency(input);

    assert.match(result.xml, /&amp;/);

    assert.match(result.xml, /&lt;teste&gt;/);
});

test("Justificativa insuficiente rejeitada", () => {

    const input =
        contingencyFixture();

    input.context.justification =
        "Falha";

    assert.throws(

        () => buildExperimentalContingency(input),

        {
            code:
                "NFCE_CONTINGENCY_JUSTIFICATION_INVALID"
        }
    );
});

test("Data inexistente rejeitada", () => {

    const input =
        contingencyFixture();

    input.context.startedAt =
        "2026-02-30T10:00:00-03:00";

    assert.throws(

        () => buildExperimentalContingency(input),

        { code: "NFCE_CONTINGENCY_DATE_INVALID" }
    );
});

test("Entrada em contingencia posterior a emissao rejeitada", () => {

    const input =
        contingencyFixture();

    input.context.startedAt =
        "2026-12-14T10:00:00-03:00";

    assert.throws(

        () => buildExperimentalContingency(input),

        { code: "NFCE_CONTINGENCY_DATE_INVALID" }
    );
});

test("Falha de internet permite preparacao experimental", () => {

    const input =
        contingencyFixture();

    input.context.reason =
        "internet_unavailable";

    assert.equal(

        buildExperimentalContingency(input)
            .contingency,

        true
    );
});

for (const reason of [

    "invalid_certificate",

    "invalid_tax_profile",

    "rejected_document",

    "unknown_failure"

]) {

    test("Motivo nao permitido: " + reason, () => {

        const input =
            contingencyFixture();

        input.context.reason =
            reason;

        assert.throws(

            () => buildExperimentalContingency(input),

            {
                code:
                    "NFCE_CONTINGENCY_REASON_INVALID"
            }
        );
    });
}

for (const state of [

    "authorized",

    "awaiting_result",

    "unknown",

    "rejected"

]) {

    test("Transmissao anterior bloqueada: " + state, () => {

        const input =
            contingencyFixture();

        input.context.normalTransmissionState =
            state;

        assert.throws(

            () => buildExperimentalContingency(input),

            {
                code:
                    "NFCE_CONTINGENCY_RECONCILIATION_REQUIRED"
            }
        );
    });
}

test("Chave anterior exige reconciliacao", () => {

    const input =
        contingencyFixture();

    input.context.previousAccessKey =
        "9".repeat(44);

    assert.throws(

        () => buildExperimentalContingency(input),

        {
            code:
                "NFCE_CONTINGENCY_RECONCILIATION_REQUIRED"
        }
    );
});

test("Numeracao nao verificada bloqueada", () => {

    const input =
        contingencyFixture();

    delete input.context.numberState;

    assert.throws(

        () => buildExperimentalContingency(input),

        {
            code:
                "NFCE_CONTINGENCY_NUMBER_UNVERIFIED"
        }
    );
});

test("Ambiente de producao bloqueado", () => {

    const input =
        contingencyFixture();

    input.context.environment =
        "production";

    assert.throws(

        () => buildExperimentalContingency(input),

        { code: "NFCE_CONTINGENCY_TEST_REQUIRED" }
    );
});

test("Contingencia exige modo experimental explicito", () => {

    const input =
        contingencyFixture();

    input.context.experimentalContingencyTest =
        false;

    assert.throws(

        () => buildExperimentalContingency(input),

        { code: "NFCE_CONTINGENCY_TEST_REQUIRED" }
    );
});

test("Delivery ainda nao utiliza contingencia presencial", () => {

    const input =
        contingencyFixture();

    input.basket.delivery = {};

    assert.throws(

        () => buildExperimentalContingency(input),

        { code: "NFCE_CONTINGENCY_BASKET_INVALID" }
    );
});

test("Alerta operacional nao equivale a prazo legal", () => {

    const input =
        contingencyFixture();

    const result =
        buildExperimentalContingency(input);

    assert.equal(

        Date.parse(result.operationalAlertAt) -

            Date.parse(input.basket.issuedAt),

        86400000
    );

    assert.equal(

        result.legalDeadlineVerified,

        false
    );
});

test("Contingencia nao autoriza ou transmite NFC-e", () => {

    const result =
        buildExperimentalContingency(
            contingencyFixture()
        );

    for (const field of [

        "signed",

        "schemaValidated",

        "authorized",

        "transmitted",

        "numberReserved",

        "queued",

        "automaticRetry",

        "emissionEnabled"

    ]) {

        assert.equal(result[field], false);
    }
});

test("Preparacao em contingencia nao modifica entrada", () => {

    const input =
        contingencyFixture();

    const before =
        JSON.stringify(input);

    buildExperimentalContingency(input);

    assert.equal(

        JSON.stringify(input),

        before
    );
});


// =====================================
// INTEGRIDADE DA CONTINGENCIA
// =====================================

const {

    assertContingencyXml,

    convertExperimentalContingencyDraft

} = require("../services/fiscal/nfceContingency");

test("Cesta preparada pode integrar assinatura em contingencia", () => {

    const input =
        contingencyFixture();

    const normal =
        buildOfflineNfceBasket(input.basket);

    const result =
        convertExperimentalContingencyDraft({

            original: normal,

            context: input.context,

            issuedAt: input.basket.issuedAt
        });

    assert.equal(

        result.xml,

        buildExperimentalContingency(input).xml
    );

    assert.equal(

        assertContingencyXml(
            result,
            result.xml
        ),

        true
    );
});

test("Conversao de documento assinado bloqueada", () => {

    const input =
        contingencyFixture();

    const normal =
        buildOfflineNfceBasket(input.basket);

    normal.signed = true;

    assert.throws(

        () => convertExperimentalContingencyDraft({

            original: normal,

            context: input.context,

            issuedAt: input.basket.issuedAt
        }),

        { code: "NFCE_CONTINGENCY_DOCUMENT_INVALID" }
    );
});

test("Documento com numeracao reservada nao pode ser convertido", () => {

    const input =
        contingencyFixture();

    const normal =
        buildOfflineNfceBasket(input.basket);

    normal.numberReserved = true;

    assert.throws(

        () => convertExperimentalContingencyDraft({

            original: normal,

            context: input.context,

            issuedAt: input.basket.issuedAt
        }),

        { code: "NFCE_CONTINGENCY_DOCUMENT_INVALID" }
    );
});

test("Data de emissao divergente bloqueia conversao", () => {

    const input =
        contingencyFixture();

    assert.throws(

        () => convertExperimentalContingencyDraft({

            original:
                buildOfflineNfceBasket(input.basket),

            context: input.context,

            issuedAt:
                "2026-12-13T10:31:00-03:00"
        }),

        { code: "NFCE_CONTINGENCY_DOCUMENT_INVALID" }
    );
});

for (const [field, from, to] of [

    ["Tipo de emissao", "tpEmis", "1"],

    ["Ambiente fiscal", "tpAmb", "1"],

    ["Modelo fiscal", "mod", "55"],

    ["Indicador presencial", "indPres", "4"],

    ["Justificativa", "xJust", "JUSTIFICATIVA ALTERADA"],

    ["Data de contingencia", "dhCont",
        "2026-12-12T10:30:00-03:00"],

    ["Numero fiscal", "nNF", "999"],

    ["Codigo numerico", "cNF", "99999999"]

]) {

    test(field + " alterado bloqueia integridade", () => {

        const draft =
            buildExperimentalContingency(
                contingencyFixture()
            );

        const xml = draft.xml.replace(

            new RegExp(
                "<" + from + ">[^<]*</" + from + ">"
            ),

            "<" + from + ">" + to + "</" + from + ">"
        );

        assert.notEqual(xml, draft.xml);

        assert.throws(

            () => assertContingencyXml(draft, xml),

            { code: "NFCE_CONTINGENCY_XML_INTEGRITY" }
        );
    });
}

test("Chave de acesso divergente bloqueia integridade", () => {

    const draft =
        buildExperimentalContingency(
            contingencyFixture()
        );

    const xml = draft.xml.replace(

        draft.accessKey,

        "9".repeat(44)
    );

    assert.throws(

        () => assertContingencyXml(draft, xml),

        { code: "NFCE_CONTINGENCY_XML_INTEGRITY" }
    );
});

test("Contingencia nao habilita emissao real", () => {

    const draft =
        buildExperimentalContingency(
            contingencyFixture()
        );

    draft.emissionEnabled = true;

    assert.throws(

        () => assertContingencyXml(
            draft,
            draft.xml
        ),

        { code: "NFCE_CONTINGENCY_SIGNING_INVALID" }
    );
});

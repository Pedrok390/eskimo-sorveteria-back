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

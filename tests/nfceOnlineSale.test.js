"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
    buildOnlineFiscalInput
} = require("../services/fiscal/nfceOnlineSale");

const id = value => value.repeat(24);

function fixture() {
    return {
        storeId: id("1"),

        merchantAccount: "test-account",

        order: {
            _id: id("2"),
            store: id("1"),
            checkout: id("3"),
            client: id("4"),

            channel: "online",
            paymentSchemaVersion: 2,
            paymentEnvironment: "test",
            paymentStatus: "paid",

            status: "confirmed",

            stockReservation: {
                status: "consumed"
            },

            fulfillmentMethod: "delivery",

            fiscalDocument: {
                issued: false
            },

            items: [{
                storeProduct: id("5"),
                quantity: 2,
                originalUnitPrice: 30,
                unitPrice: 28.5,
                subtotal: 57
            }],

            originalSubtotal: 60,
            promotionDiscount: 3,
            subtotal: 57,
            adjustedSubtotal: 57,

            serviceFee: {
                amount: 2
            },

            deliveryFee: 18.1,

            total: 77.1
        },

        checkout: {
            _id: id("3"),
            store: id("1"),
            client: id("4"),
            channel: "online",
            fulfillmentMethod: "delivery",
            status: "completed",
            amountInCents: 7710,
            currency: "BRL"
        },

        payments: [{
            _id: id("6"),
            store: id("1"),
            order: id("2"),
            method: "pix",
            status: "approved",
            currency: "BRL",
            amountInCents: 7710,
            changeInCents: 0,
            refundedAmountInCents: 0,
            approvedAttempt: id("7"),
            approvedAt: new Date()
        }],

        attempts: [{
            _id: id("7"),
            payment: id("6"),
            provider: "mercado_pago",
            processingMode: "integrated",
            environment: "test",
            merchantAccount: "test-account",
            status: "approved",
            providerStatus: "approved",
            active: false,
            currency: "BRL",
            refundedAmountInCents: 0,
            amountInCents: 7710,
            externalReference: "checkout-test",
            providerPaymentId: "123456789",
            approvedAt: new Date()
        }]
    };
}

test("Pedido online preserva os valores originais", () => {
    const result = buildOnlineFiscalInput(fixture());

    assert.equal(result.grossCents, 6000);
    assert.equal(result.discountCents, 300);
    assert.equal(result.productsTotalCents, 5700);
    assert.equal(result.serviceFeeCents, 200);
    assert.equal(result.deliveryFeeCents, 1810);
    assert.equal(result.totalCents, 7710);
});

test("Pix online identificado como integrado", () => {
    const result = buildOnlineFiscalInput(fixture());

    assert.equal(
        result.payments[0].type,
        "pix_dynamic"
    );

    assert.equal(
        result.payments[0].integration,
        "integrated"
    );
});

test("Pedido nao pago bloqueado", () => {
    const input = fixture();

    input.order.paymentStatus = "unpaid";

    assert.throws(
        () => buildOnlineFiscalInput(input),

        { code: "NFCE_ONLINE_ORDER_STATE_INVALID" }
    );
});

test("Pedido cancelado bloqueado", () => {
    const input = fixture();

    input.order.status = "cancelled";

    assert.throws(
        () => buildOnlineFiscalInput(input),

        { code: "NFCE_ONLINE_ORDER_STATE_INVALID" }
    );
});

test("Pagamento estornado bloqueado", () => {
    const input = fixture();

    input.payments[0].refundedAmountInCents = 100;

    assert.throws(
        () => buildOnlineFiscalInput(input),

        { code: "NFCE_ONLINE_PAYMENT_STATE_INVALID" }
    );
});

test("Checkout com total divergente bloqueado", () => {
    const input = fixture();

    input.checkout.amountInCents = 8000;

    assert.throws(
        () => buildOnlineFiscalInput(input),

        { code: "NFCE_ONLINE_CHECKOUT_TOTAL_MISMATCH" }
    );
});

test("Conta recebedora divergente bloqueada", () => {
    const input = fixture();

    input.attempts[0].merchantAccount = "other-account";

    assert.throws(
        () => buildOnlineFiscalInput(input),

        { code: "NFCE_ONLINE_ATTEMPT_INVALID" }
    );
});

test("Pedido de outra unidade bloqueado", () => {
    const input = fixture();

    input.order.store = id("8");

    assert.throws(
        () => buildOnlineFiscalInput(input),

        { code: "NFCE_ONLINE_STORE_MISMATCH" }
    );
});

test("Taxa de entrega divergente bloqueada", () => {
    const input = fixture();

    input.order.deliveryFee = 20;

    assert.throws(
        () => buildOnlineFiscalInput(input),

        { code: "NFCE_ONLINE_TOTAL_MISMATCH" }
    );
});

test("Snapshot financeiro deterministico", () => {
    const input = fixture();

    assert.equal(
        buildOnlineFiscalInput(input).snapshotHash,

        buildOnlineFiscalInput(input).snapshotHash
    );
});

test("Nota previamente emitida bloqueada", () => {
    const input = fixture();

    input.order.fiscalDocument.issued = true;

    assert.throws(
        () => buildOnlineFiscalInput(input),

        { code: "NFCE_ONLINE_ALREADY_ISSUED" }
    );
});

test("Validacao financeira nao habilita emissao", () => {
    const result = buildOnlineFiscalInput(fixture());

    assert.equal(result.financialValidated, true);
    assert.equal(result.fiscalPreparationReady, false);
    assert.equal(result.authorized, false);
    assert.equal(result.transmitted, false);
    assert.equal(result.emissionEnabled, false);
});


function simulationFixture() {

    const input = fixture();

    const runId =
        "12345678-1234-4234-8234-123456789abc";

    input.simulation = true;

    input.merchantAccount =
        "eskimo-local-simulation";

    input.checkout.requestId = runId;

    input.checkout.requestHash =
        "local-simulation:" + runId;

    input.checkout.delivery = {

        quoteId: "SIMULATED-" + runId
    };

    input.attempts[0].merchantAccount =
        "eskimo-local-simulation";

    input.attempts[0].providerPaymentId =
        "LOCAL-SIMULATION-" + runId;

    input.attempts[0].statusDetail =
        "local_simulation";

    return input;
}

test("Pagamento simulado reconhecido explicitamente", () => {

    const result =
        buildOnlineFiscalInput(simulationFixture());

    assert.equal(result.financialValidated, true);

    assert.equal(result.simulatedPayment, true);

    assert.equal(result.totalCents, 7710);

    assert.equal(result.fiscalPreparationReady, false);

    assert.equal(result.emissionEnabled, false);
});

test("Simulacao bloqueada no fluxo normal", () => {

    const input = simulationFixture();

    input.simulation = false;

    assert.throws(

        () => buildOnlineFiscalInput(input),

        {
            code:
                "NFCE_ONLINE_SIMULATION_MODE_REQUIRED"
        }
    );
});

test("Identificador simulado divergente bloqueado", () => {

    const input = simulationFixture();

    input.attempts[0].providerPaymentId =
        "LOCAL-SIMULATION-invalid";

    assert.throws(

        () => buildOnlineFiscalInput(input),

        {
            code:
                "NFCE_ONLINE_PROVIDER_PAYMENT_INVALID"
        }
    );
});

test("Checkout simulado sem marcadores validos rejeitado", () => {

    const input = simulationFixture();

    input.checkout.requestHash = "invalid";

    assert.throws(

        () => buildOnlineFiscalInput(input),

        {
            code:
                "NFCE_ONLINE_SIMULATION_INVALID"
        }
    );
});

test("Identificador nao numerico rejeitado no fluxo normal", () => {

    const input = fixture();

    input.attempts[0].providerPaymentId =
        "LOCAL-SIMULATION-invalid";

    assert.throws(

        () => buildOnlineFiscalInput(input),

        {
            code:
                "NFCE_ONLINE_PROVIDER_PAYMENT_INVALID"
        }
    );
});

test("Pagamento simulado sem status de simulacao rejeitado", () => {

    const input = simulationFixture();

    input.attempts[0].statusDetail =
        "accredited";

    assert.throws(

        () => buildOnlineFiscalInput(input),

        {
            code:
                "NFCE_ONLINE_PROVIDER_PAYMENT_INVALID"
        }
    );
});

test("Conta normal nao pode utilizar modo simulado", () => {

    const input = fixture();

    input.simulation = true;

    assert.throws(

        () => buildOnlineFiscalInput(input),

        {
            code:
                "NFCE_ONLINE_SIMULATION_INVALID"
        }
    );
});


function recipientFixture() {

    const input = fixture();

    const address = {

        street: "RUA DE TESTE",

        number: "100",

        complement: "",

        neighborhood: "CENTRO",

        city: "Rio de Janeiro",

        state: "RJ",

        zipCode: "20000-000"
    };

    input.includeDeliveryRecipient = true;

    input.checkout.fiscalRecipientConfirmed = true;

    input.checkout.fiscalRecipientCpf =
        "12345678909";

    input.checkout.deliveryAddress = {
        ...address
    };

    input.checkout.delivery = {

        feeInCents: 1810
    };

    input.order.customer = {

        address: {
            ...address
        }
    };

    return input;
}

test("Destinatario fiscal recuperado do checkout", () => {

    const result =
        buildOnlineFiscalInput(recipientFixture());

    assert.equal(
        result.deliveryRecipient.recipientCpf,
        "12345678909"
    );

    assert.equal(
        result.deliveryRecipient.address.cityCode,
        "3304557"
    );

    assert.equal(
        result.deliveryRecipient.address.zipCode,
        "20000000"
    );

    assert.equal(
        result.deliveryRecipient.deliveryFeeCents,
        1810
    );

    assert.equal(
        result.deliveryRecipient.serviceFeeCents,
        200
    );

    assert.equal(
        result.totalCents,
        7710
    );
});

test("CPF sem confirmacao fiscal nao pode ser utilizado", () => {

    const input = recipientFixture();

    input.checkout.fiscalRecipientConfirmed = false;

    assert.throws(
        () => buildOnlineFiscalInput(input),

        {
            code:
                "NFCE_ONLINE_RECIPIENT_NOT_CONFIRMED"
        }
    );
});

test("CPF do cadastro nao substitui destinatario fiscal", () => {

    const input = recipientFixture();

    input.checkout.fiscalRecipientCpf = null;

    input.order.customer.cpf =
        "12345678909";

    assert.throws(
        () => buildOnlineFiscalInput(input),

        {
            code:
                "NFCE_ONLINE_RECIPIENT_REQUIRED"
        }
    );
});

test("CPF fiscal invalido rejeitado", () => {

    const input = recipientFixture();

    input.checkout.fiscalRecipientCpf =
        "11111111111";

    assert.throws(
        () => buildOnlineFiscalInput(input),

        {
            code:
                "NFCE_RECIPIENT_CPF_INVALID"
        }
    );
});

test("Endereco divergente entre pedido e checkout bloqueado", () => {

    const input = recipientFixture();

    input.order.customer.address.number =
        "101";

    assert.throws(
        () => buildOnlineFiscalInput(input),

        {
            code:
                "NFCE_ONLINE_DELIVERY_ADDRESS_MISMATCH"
        }
    );
});

test("Endereco historico ausente bloqueado", () => {

    const input = recipientFixture();

    input.checkout.deliveryAddress = null;

    assert.throws(
        () => buildOnlineFiscalInput(input),

        {
            code:
                "NFCE_ONLINE_DELIVERY_ADDRESS_REQUIRED"
        }
    );
});

test("Municipio ainda nao implementado bloqueado", () => {

    const input = recipientFixture();

    input.checkout.deliveryAddress.city =
        "Niteroi";

    assert.throws(
        () => buildOnlineFiscalInput(input),

        {
            code:
                "NFCE_ONLINE_DELIVERY_CITY_UNSUPPORTED"
        }
    );
});

test("Frete historico divergente bloqueado", () => {

    const input = recipientFixture();

    input.checkout.delivery.feeInCents =
        1800;

    assert.throws(
        () => buildOnlineFiscalInput(input),

        {
            code:
                "NFCE_ONLINE_DELIVERY_FEE_MISMATCH"
        }
    );
});

test("CEP invalido bloqueado", () => {

    const input = recipientFixture();

    input.checkout.deliveryAddress.zipCode =
        "INVALIDO";

    assert.throws(
        () => buildOnlineFiscalInput(input),

        {
            code:
                "NFCE_ONLINE_DELIVERY_ADDRESS_INVALID"
        }
    );
});

test("Destinatario integra snapshot fiscal", () => {

    const input = recipientFixture();

    const before =
        buildOnlineFiscalInput(input);

    input.checkout.deliveryAddress.number =
        "200";

    input.order.customer.address.number =
        "200";

    const after =
        buildOnlineFiscalInput(input);

    assert.notEqual(
        before.snapshotHash,
        after.snapshotHash
    );
});

test("Consulta financeira padrao nao recupera CPF fiscal", () => {

    const input = recipientFixture();

    input.includeDeliveryRecipient = false;

    const result =
        buildOnlineFiscalInput(input);

    assert.equal(
        Object.hasOwn(result, "deliveryRecipient"),
        false
    );
});

test("Destinatario completo nao habilita emissao", () => {

    const result =
        buildOnlineFiscalInput(recipientFixture());

    assert.equal(result.authorized, false);
    assert.equal(result.transmitted, false);
    assert.equal(result.emissionEnabled, false);
    assert.equal(result.fiscalPreparationReady, false);
});


// =====================================
// PREPARACAO ONLINE COM PROVEDORES
// =====================================

const {
    buildExperimentalOnlineDeliveryInput
} = require("../services/fiscal/nfceOnlinePreparation");

function completeOnlinePreparationFixture() {

    const input = recipientFixture();

    const simulated = simulationFixture();

    input.simulation = true;

    input.merchantAccount =
        simulated.merchantAccount;

    input.checkout.requestId =
        simulated.checkout.requestId;

    input.checkout.requestHash =
        simulated.checkout.requestHash;

    input.checkout.delivery.quoteId =
        simulated.checkout.delivery.quoteId;

    input.attempts =
        simulated.attempts;

    const sale = buildOnlineFiscalInput(input);

    const payment = sale.payments[0];

    return {

        sale,

        experimentalProviderTest: true,

        paymentEvidence: [{

            source: "test_fixture",

            storeId: sale.storeId,

            orderId: sale.orderId,

            paymentId: payment.paymentId,

            attemptId: payment.attemptId,

            provider: "mercado_pago",

            providerPaymentId:
                payment.providerPaymentId,

            amountCents: payment.amountCents,

            acquirerCnpj: "11222333000181",

            authorization: "TESTE-PIX-0001"

        }],

        carrierEvidence: {

            source: "test_fixture",

            storeId: sale.storeId,

            orderId: sale.orderId,

            provider: "uber_direct",

            cnpj: "11222333000181",

            name: "TRANSPORTADOR FICTICIO"

        },

        document: {

            environment: "homologation",

            offlineTest: true,

            issuedAt:
                "2026-12-13T10:30:00-03:00",

            series: 1,

            number: 1,

            numericCode: "12345678"

        }
    };
}

test("Preparacao online preserva Pix integrado", () => {

    const input =
        completeOnlinePreparationFixture();

    const result =
        buildExperimentalOnlineDeliveryInput(input);

    assert.equal(result.payments[0].type, "pix_dynamic");

    assert.equal(
        result.payments[0].integration,
        "integrated"
    );

    assert.equal(
        result.payments[0].amountCents,
        7710
    );

    assert.equal(
        result.delivery.deliveryFeeCents,
        1810
    );

    assert.equal(
        result.delivery.serviceFeeCents,
        200
    );

    assert.equal(
        result.delivery.recipientCpf,
        "12345678909"
    );

    assert.equal(
        result.experimentalDeliveryTest,
        true
    );
});

test("Preparacao experimental rejeita producao", () => {

    const input =
        completeOnlinePreparationFixture();

    input.document.environment = "production";

    assert.throws(

        () => buildExperimentalOnlineDeliveryInput(input),

        { code: "NFCE_ONLINE_PROVIDER_TEST_REQUIRED" }
    );
});

test("Preparacao exige autorizacao experimental explicita", () => {

    const input =
        completeOnlinePreparationFixture();

    input.experimentalProviderTest = false;

    assert.throws(

        () => buildExperimentalOnlineDeliveryInput(input),

        { code: "NFCE_ONLINE_PROVIDER_TEST_REQUIRED" }
    );
});

test("Dados ficticios nao podem ser usados em venda real", () => {

    const input =
        completeOnlinePreparationFixture();

    input.sale.simulatedPayment = false;

    assert.throws(

        () => buildExperimentalOnlineDeliveryInput(input),

        { code: "NFCE_ONLINE_EXPERIMENTAL_SALE_REQUIRED" }
    );
});

test("Alteracao do snapshot fiscal bloqueada", () => {

    const input =
        completeOnlinePreparationFixture();

    input.sale.totalCents += 100;

    assert.throws(

        () => buildExperimentalOnlineDeliveryInput(input),

        { code: "NFCE_ONLINE_SNAPSHOT_MISMATCH" }
    );
});

test("Identificador de pagamento divergente bloqueado", () => {

    const input =
        completeOnlinePreparationFixture();

    input.paymentEvidence[0].providerPaymentId =
        "LOCAL-SIMULATION-DIVERGENTE";

    assert.throws(

        () => buildExperimentalOnlineDeliveryInput(input),

        { code: "NFCE_ONLINE_PAYMENT_EVIDENCE_MISMATCH" }
    );
});

test("Pix sem autorizacao experimental bloqueado", () => {

    const input =
        completeOnlinePreparationFixture();

    input.paymentEvidence[0].authorization = null;

    assert.throws(

        () => buildExperimentalOnlineDeliveryInput(input),

        { code: "NFCE_ONLINE_AUTHORIZATION_REQUIRED" }
    );
});

test("CNPJ da instituicao de pagamento validado", () => {

    const input =
        completeOnlinePreparationFixture();

    input.paymentEvidence[0].acquirerCnpj =
        "00000000000000";

    assert.throws(

        () => buildExperimentalOnlineDeliveryInput(input),

        { code: "NFCE_ONLINE_ACQUIRER_INVALID" }
    );
});

test("Transportador de outro pedido bloqueado", () => {

    const input =
        completeOnlinePreparationFixture();

    input.carrierEvidence.orderId = id("9");

    assert.throws(

        () => buildExperimentalOnlineDeliveryInput(input),

        { code: "NFCE_ONLINE_CARRIER_EVIDENCE_MISMATCH" }
    );
});

test("XML online completo preserva Pix e delivery", () => {

    const input =
        completeOnlinePreparationFixture();

    const prepared =
        buildExperimentalOnlineDeliveryInput(input);

    const {
        prepareOfflineNfceBasket
    } = require("../services/fiscal/nfcePreparation");

    const storeId = input.sale.storeId;

    const productId =
        prepared.items[0].storeProductId;

    const profileId =
        "11111111-1111-4111-8111-111111111111";

    const result = prepareOfflineNfceBasket({

        ...prepared,

        issuer: {

            store: storeId,

            legalName: "EMITENTE FICTICIO",

            cnpj: "11222333000181",

            stateRegistration: "12345678",

            taxRegime: 1,

            address: {

                street: "RUA DE TESTE",

                number: "100",

                neighborhood: "CENTRO",

                city: "RIO DE JANEIRO",

                cityCode: "3304557",

                state: "RJ",

                zipCode: "20000000"
            }
        },

        configuration: {

            store: storeId,

            revision: 1,

            profiles: [{

                profileId,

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

            }],

            categoryRules: [{

                category: "TESTE",

                profileId

            }],

            productRules: [{

                storeProductId: productId,

                profileId: "",

                gtin: "SEM GTIN"

            }]
        },

        storeProducts: [{

            _id: productId,

            store: storeId,

            available: true,

            product: {

                name: "PRODUTO FICTICIO",

                category: "TESTE"
            }
        }]
    });

    assert.equal(result.totalCents, 7710);

    assert.match(
        result.xml,
        /<indPres>4<\/indPres>/
    );

    assert.match(
        result.xml,
        /<tPag>17<\/tPag>/
    );

    assert.match(
        result.xml,
        /<tpIntegra>1<\/tpIntegra>/
    );

    assert.match(
        result.xml,
        /<cAut>TESTE-PIX-0001<\/cAut>/
    );

    assert.match(
        result.xml,
        /<vNF>77.10<\/vNF>/
    );

    assert.match(
        result.xml,
        /<vFrete>18.10<\/vFrete>/
    );

    assert.match(
        result.xml,
        /<vOutro>2.00<\/vOutro>/
    );

    assert.equal(result.authorized, false);

    assert.equal(result.transmitted, false);

    assert.equal(result.emissionEnabled, false);
});

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
    prepareIfoodOrder
} = require("../services/ifood/ifoodOrderPayload");

const {
    TEST_MERCHANTS
} = require("../services/ifood/ifoodPolicy");

const now = Date.now();

const merchantId = TEST_MERCHANTS[0];

function fixture() {

    return {

        merchantId,

        now,

        quote: {

            provider: "ifood",

            environment: "test",

            merchantId,

            quoteId:
                "b8de287f-c162-4c7f-8a6c-230c94b2afa7",

            currency: "BRL",

            feeInCents: 1299,

            expiresAt:
                new Date(now + 600000).toISOString(),

            coordinates: {

                latitude: -9.81,

                longitude: -67.94
            }
        },

        order: {

            orderId:
                "507f1f77bcf86cd799439011",

            paymentStatus: "paid",

            stockReservationStatus: "consumed",

            status: "preparing",

            deliveryFeeInCents: 1299,

            serviceFeeInCents: 0,

            paidAmountInCents: 2299,

            customer: {

                name: "Cliente Teste",

                phone: "21999999999",

                address: {

                    street: "Rua de Teste",

                    number: "100",

                    neighborhood: "Bairro Teste",

                    city: "Bujari",

                    state: "AC",

                    zipCode: "12345-678",

                    coordinates: {

                        latitude: -9.81,

                        longitude: -67.94
                    }
                }
            },

            items: [

                {
                    name: "Sorvete Teste",

                    quantity: 2,

                    unitPriceInCents: 500
                }
            ]
        }
    };
}

test("Pedido pago preparado corretamente", () => {

    const input = fixture();

    const result = prepareIfoodOrder(input);

    assert.equal(result.provider, "ifood");

    assert.equal(result.method, "POST");

    assert.equal(

        result.path,

        "/shipping/v1.0/merchants/" +
            merchantId +
            "/orders"
    );

    assert.equal(

        result.body.delivery.merchantFee,

        12.99
    );

    assert.equal(

        result.body.items[0].totalPrice,

        10
    );

    assert.equal(

        result.body.delivery.quoteId,

        input.quote.quoteId
    );

    assert.equal(

        result.body.customer.phone.type,

        "CUSTOMER"
    );

    assert.equal(

        result.body.customer.phone.countryCode,

        "55"
    );

    assert.equal(

        result.body.delivery.deliveryAddress.postalCode,

        "12345678"
    );

    assert.match(

        result.body.items[0].id,

        /^[a-f0-9-]{36}$/i
    );
});

test("Pedido previamente pago nao envia payments", () => {

    const result = prepareIfoodOrder(fixture());

    assert.equal(

        Object.hasOwn(result.body, "payments"),

        false
    );
});

test("Preparacao nao permite contratacao externa", () => {

    const result = prepareIfoodOrder(fixture());

    assert.equal(

        result.dispatchAllowed,

        false
    );
});

for (const [field, value] of [

    ["paymentStatus", "pending"],

    ["paymentStatus", "refunded"],

    ["stockReservationStatus", "reserved"],

    ["status", "confirmed"],

    ["status", "completed"]

]) {

    test("Pedido indisponivel bloqueado: " + field + "=" + value, () => {

        const input = fixture();

        input.order[field] = value;

        assert.throws(

            () => prepareIfoodOrder(input),

            error =>
                error.code === "IFOOD_ORDER_NOT_READY"
        );
    });
}

test("Cotacao expirada bloqueada", () => {

    const input = fixture();

    input.quote.expiresAt =
        new Date(now - 1000).toISOString();

    assert.throws(

        () => prepareIfoodOrder(input),

        error =>
            error.code === "IFOOD_ORDER_QUOTE_EXPIRED"
    );
});

test("Cotacao de outro merchant bloqueada", () => {

    const input = fixture();

    input.quote.merchantId = TEST_MERCHANTS[1];

    assert.throws(

        () => prepareIfoodOrder(input),

        error =>
            error.code === "IFOOD_ORDER_QUOTE_INVALID"
    );
});

test("Cotacao Uber nao pode ser enviada ao iFood", () => {

    const input = fixture();

    input.quote.provider = "uber_direct";

    assert.throws(

        () => prepareIfoodOrder(input),

        error =>
            error.code === "IFOOD_ORDER_QUOTE_INVALID"
    );
});

test("Endereco divergente da cotacao bloqueado", () => {

    const input = fixture();

    input.order.customer.address.coordinates.latitude =
        -9.82;

    assert.throws(

        () => prepareIfoodOrder(input),

        error =>
            error.code ===
                "IFOOD_ORDER_QUOTE_ADDRESS_MISMATCH"
    );
});

test("Frete alterado bloqueado", () => {

    const input = fixture();

    input.order.deliveryFeeInCents = 1499;

    assert.throws(

        () => prepareIfoodOrder(input),

        error =>
            error.code === "IFOOD_DELIVERY_FEE_CHANGED"
    );
});

test("Valor pago divergente bloqueado", () => {

    const input = fixture();

    input.order.paidAmountInCents = 1000;

    assert.throws(

        () => prepareIfoodOrder(input),

        error =>
            error.code === "IFOOD_ORDER_AMOUNT_MISMATCH"
    );
});

test("Taxa de servico local contabilizada", () => {

    const input = fixture();

    input.order.serviceFeeInCents = 100;

    input.order.paidAmountInCents = 2399;

    const result = prepareIfoodOrder(input);

    assert.equal(

        result.body.delivery.merchantFee,

        12.99
    );

    assert.equal(

        Object.hasOwn(result.body, "payments"),

        false
    );
});

test("Telefone invalido bloqueado", () => {

    const input = fixture();

    input.order.customer.phone = "123";

    assert.throws(

        () => prepareIfoodOrder(input)
    );
});

test("Quantidade invalida bloqueada", () => {

    const input = fixture();

    input.order.items[0].quantity = 0;

    assert.throws(

        () => prepareIfoodOrder(input)
    );
});

test("Preco negativo bloqueado", () => {

    const input = fixture();

    input.order.items[0].unitPriceInCents = -100;

    assert.throws(

        () => prepareIfoodOrder(input)
    );
});

test("Tempo de preparacao configuravel", () => {

    const input = fixture();

    input.preparationSeconds = 300;

    assert.equal(

        prepareIfoodOrder(input)
            .body.delivery.preparationTime,

        300
    );
});

test("Merchant de producao bloqueado", () => {

    const input = fixture();

    input.merchantId =
        "11111111-1111-4111-8111-111111111111";

    assert.throws(

        () => prepareIfoodOrder(input)
    );
});

test("Dados adicionais nao sao enviados ao provedor", () => {

    const input = fixture();

    input.order.customer.cpf = "fixture-cpf";

    input.order.customer.email = "fixture-email";

    input.order.items[0].unitCost = 100;

    const result = prepareIfoodOrder(input);

    assert.equal(

        Object.hasOwn(result.body.customer, "cpf"),

        false
    );

    assert.equal(

        Object.hasOwn(result.body.customer, "email"),

        false
    );

    assert.equal(

        Object.hasOwn(result.body.items[0], "unitCost"),

        false
    );
});

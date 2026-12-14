"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
    validateOnlineItems
} = require("../utils/onlineCartSecurity");

const ownerGuard =
    require("../middlewares/requireManagementOwner");

const apiErrorHandler =
    require("../middlewares/apiErrorHandler");

const productId =
    "507f1f77bcf86cd799439011";

const item = {
    productId,
    quantity: 1
};

function response() {

    return {
        statusCode: 200,
        body: null,
        headers: {},

        status(value) {

            this.statusCode = value;
            return this;
        },

        setHeader(key, value) {

            this.headers[key] = value;
        },

        send(body) {

            this.body = body;
            return this;
        }
    };
}

test("Carrinho valido aceito", () => {

    assert.equal(
        validateOnlineItems([item]).valid,
        true
    );
});

for (const input of [

    undefined,
    null,
    {},
    [],
    [null],
    [true],
    [{ ...item, productId: 123 }],
    [{ ...item, productId: "invalid" }],
    [{ ...item, quantity: "10" }],
    [{ ...item, quantity: 0 }],
    [{ ...item, quantity: -1 }],
    [{ ...item, quantity: 1.5 }],
    [{ ...item, quantity: 101 }],
    Array.from({ length: 51 }, () => item)

]) {

    test(
        "Carrinho invalido rejeitado: " +
        String(JSON.stringify(input)).slice(0, 80),

        () => {

            assert.equal(
                validateOnlineItems(input).valid,
                false
            );
        }
    );
}

test("Quantidade acumulada de produto bloqueada", () => {

    const result = validateOnlineItems([

        { productId, quantity: 60 },

        {
            productId: productId.toUpperCase(),
            quantity: 41
        }
    ]);

    assert.equal(result.valid, false);

    assert.equal(
        result.code,
        "ONLINE_CART_QUANTITY_LIMIT"
    );
});

test("Quantidade acumulada dentro do limite aceita", () => {

    assert.equal(

        validateOnlineItems([

            { productId, quantity: 50 },

            { productId, quantity: 50 }

        ]).valid,

        true
    );
});

test("Campos comerciais do navegador descartados", () => {

    const result = validateOnlineItems([{

        ...item,

        price: 0.01,

        discount: 100,

        total: 0,

        store: "outra-loja",

        active: true
    }]);

    assert.deepEqual(
        result.items,
        [item]
    );
});

test("Proprietario ativo autorizado", () => {

    let called = false;

    ownerGuard(

        {
            authenticatedUser: {
                active: true,
                role: "owner"
            }
        },

        response(),

        () => called = true
    );

    assert.equal(called, true);
});

for (const user of [

    null,

    { active: true, role: "employee" },

    { active: true, role: "customer" },

    { active: false, role: "owner" }

]) {

    test(
        "Criacao de loja bloqueada para: " +
        JSON.stringify(user),

        () => {

            const res = response();

            ownerGuard(

                { authenticatedUser: user },

                res,

                () => assert.fail(
                    "Acesso indevidamente autorizado"
                )
            );

            assert.equal(res.statusCode, 403);
        }
    );
}

test("Role enviado no corpo nao concede permissao", () => {

    const res = response();

    ownerGuard(

        {
            body: { role: "owner" }
        },

        res,

        () => assert.fail("Permissao indevida")
    );

    assert.equal(res.statusCode, 403);
});

test("Erro interno nao retorna dados privados", () => {

    const res = response();

    apiErrorHandler(

        new Error("INFORMACAO_INTERNA_FICTICIA"),

        {},

        res,

        () => assert.fail()
    );

    assert.equal(res.statusCode, 500);

    assert.ok(
        !JSON.stringify(res.body)
            .includes("INFORMACAO_INTERNA_FICTICIA")
    );
});

test("Erro comercial conhecido preserva mensagem", () => {

    const res = response();

    apiErrorHandler(

        {
            statusCode: 409,
            message: "Estoque indisponivel"
        },

        {},

        res,

        () => assert.fail()
    );

    assert.equal(res.statusCode, 409);

    assert.equal(
        res.body.message,
        "Estoque indisponivel"
    );
});

test("JSON invalido nao expoe corpo da requisicao", () => {

    const res = response();

    apiErrorHandler(

        {
            status: 400,
            type: "entity.parse.failed",
            message: "DADO_PRIVADO_FICTICIO"
        },

        {},

        res,

        () => assert.fail()
    );

    assert.equal(res.statusCode, 400);

    assert.ok(
        !JSON.stringify(res.body)
            .includes("DADO_PRIVADO_FICTICIO")
    );
});

test("Status HTTP incorreto retorna 500", () => {

    const res = response();

    apiErrorHandler(

        { statusCode: 999 },

        {},

        res,

        () => assert.fail()
    );

    assert.equal(res.statusCode, 500);
});

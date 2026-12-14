"use strict";

const test = require("node:test");

const assert = require(
    "node:assert/strict"
);

const {

    normalizeEmail,

    normalizePhone,

    validateCustomerAuthInput

} = require(
    "../utils/customerAuthValidation"
);

function signup(overrides = {}) {

    return {

        name: "Cliente Teste",

        email: "cliente@example.test",

        password: "SenhaTeste123",

        phone: "21999999999",

        ...overrides
    };
}

test("Email normalizado", () => {

    assert.equal(

        normalizeEmail(
            " CLIENTE@EXAMPLE.TEST "
        ),

        "cliente@example.test"
    );
});

test("Email invalido rejeitado", () => {

    assert.equal(

        validateCustomerAuthInput(
            "check",
            {
                email: "invalido"
            }
        ).valid,

        false
    );
});

test("Email como objeto rejeitado", () => {

    assert.equal(

        validateCustomerAuthInput(
            "check",
            {
                email: {
                    value: "teste"
                }
            }
        ).valid,

        false
    );
});

test("Email acima do limite rejeitado", () => {

    assert.equal(

        validateCustomerAuthInput(
            "check",
            {
                email:
                    "a".repeat(255) +
                    "@example.test"
            }
        ).valid,

        false
    );
});

test("Corpo ausente rejeitado", () => {

    assert.equal(

        validateCustomerAuthInput(
            "signup",
            null
        ).valid,

        false
    );
});

test("Cadastro valido aceito", () => {

    assert.equal(

        validateCustomerAuthInput(
            "signup",
            signup()
        ).valid,

        true
    );
});

test("Nome curto rejeitado", () => {

    assert.equal(

        validateCustomerAuthInput(
            "signup",
            signup({
                name: "AB"
            })
        ).valid,

        false
    );
});

test("Nome acima do limite rejeitado", () => {

    assert.equal(

        validateCustomerAuthInput(
            "signup",
            signup({
                name: "A".repeat(121)
            })
        ).valid,

        false
    );
});

test("Telefone formatado normalizado", () => {

    assert.equal(

        normalizePhone(
            "(21) 99999-9999"
        ),

        "21999999999"
    );
});

test("Telefone com codigo do Brasil aceito", () => {

    assert.equal(

        normalizePhone(
            "+55 (21) 99999-9999"
        ),

        "21999999999"
    );
});

test("Telefone com letras rejeitado", () => {

    assert.equal(

        validateCustomerAuthInput(
            "signup",
            signup({
                phone: "abc21999999999"
            })
        ).valid,

        false
    );
});

test("Telefone invalido rejeitado", () => {

    assert.equal(

        validateCustomerAuthInput(
            "signup",
            signup({
                phone: "123"
            })
        ).valid,

        false
    );
});

test("Senha curta rejeitada no cadastro", () => {

    assert.equal(

        validateCustomerAuthInput(
            "signup",
            signup({
                password: "1234567"
            })
        ).valid,

        false
    );
});

test("Senha de 72 bytes aceita", () => {

    assert.equal(

        validateCustomerAuthInput(
            "signup",
            signup({
                password: "A".repeat(72)
            })
        ).valid,

        true
    );
});

test("Senha de 73 bytes rejeitada", () => {

    assert.equal(

        validateCustomerAuthInput(
            "signup",
            signup({
                password: "A".repeat(73)
            })
        ).valid,

        false
    );
});

test("Limite considera bytes UTF8", () => {

    assert.equal(

        validateCustomerAuthInput(
            "signup",
            signup({
                password:
                    "\u00e9".repeat(37)
            })
        ).valid,

        false
    );
});

test("Senha antiga curta permanece compativel no login", () => {

    assert.equal(

        validateCustomerAuthInput(
            "password",
            {
                email:
                    "cliente@example.test",

                password: "123"
            }
        ).valid,

        true
    );
});

test("Senha vazia rejeitada", () => {

    assert.equal(

        validateCustomerAuthInput(
            "password",
            {
                email:
                    "cliente@example.test",

                password: ""
            }
        ).valid,

        false
    );
});

test("Senha nao sofre normalizacao", () => {

    const result =
        validateCustomerAuthInput(
            "password",
            {
                email:
                    "cliente@example.test",

                password: "  MinhaSenha  "
            }
        );

    assert.equal(

        result.data.password,

        "  MinhaSenha  "
    );
});

test("Codigo preserva zero inicial", () => {

    const result =
        validateCustomerAuthInput(
            "verifyCode",
            {
                email:
                    "cliente@example.test",

                code: "012345"
            }
        );

    assert.equal(
        result.valid,
        true
    );

    assert.equal(
        result.data.code,
        "012345"
    );
});

test("Codigo numerico rejeitado", () => {

    assert.equal(

        validateCustomerAuthInput(
            "verifyCode",
            {
                email:
                    "cliente@example.test",

                code: 123456
            }
        ).valid,

        false
    );
});

test("Codigo com letras rejeitado", () => {

    assert.equal(

        validateCustomerAuthInput(
            "verifyCode",
            {
                email:
                    "cliente@example.test",

                code: "12A456"
            }
        ).valid,

        false
    );
});

test("Codigo com tamanho incorreto rejeitado", () => {

    assert.equal(

        validateCustomerAuthInput(
            "verifyCode",
            {
                email:
                    "cliente@example.test",

                code: "12345"
            }
        ).valid,

        false
    );
});

test("Operacao desconhecida rejeitada", () => {

    assert.equal(

        validateCustomerAuthInput(
            "unknown",
            signup()
        ).valid,

        false
    );
});

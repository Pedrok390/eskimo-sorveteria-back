"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
    MAX_ADDRESSES,
    validateProfile,
    validateAddress,
    isAddressId
} = require("../utils/customerAccountValidation");

const profile = {
    name: "Cliente Teste",
    phone: "21999999999"
};

const address = {
    label: "Casa",
    street: "Rua de Teste",
    number: "100",
    complement: "",
    neighborhood: "Campinho",
    city: "Rio de Janeiro",
    state: "RJ",
    zipCode: "21330-000",
    reference: ""
};

test("Perfil valido aceito", () => {

    assert.deepEqual(
        validateProfile(profile).data,
        profile
    );
});

test("Nome normalizado", () => {

    assert.equal(
        validateProfile({
            ...profile,
            name: " Cliente Teste "
        }).data.name,
        "Cliente Teste"
    );
});

test("Nome curto rejeitado", () => {

    assert.equal(
        validateProfile({
            ...profile,
            name: "AB"
        }).valid,
        false
    );
});

test("Nome longo rejeitado", () => {

    assert.equal(
        validateProfile({
            ...profile,
            name: "A".repeat(121)
        }).valid,
        false
    );
});

test("Nome com caractere de controle rejeitado", () => {

    assert.equal(
        validateProfile({
            ...profile,
            name: "Cliente\u0000Teste"
        }).valid,
        false
    );
});

test("Telefone formatado aceito", () => {

    assert.equal(
        validateProfile({
            ...profile,
            phone: "(21) 99999-9999"
        }).data.phone,
        "21999999999"
    );
});

test("Telefone com codigo do Brasil aceito", () => {

    assert.equal(
        validateProfile({
            ...profile,
            phone: "+55 (21) 99999-9999"
        }).data.phone,
        "21999999999"
    );
});

test("Telefone com letras rejeitado", () => {

    assert.equal(
        validateProfile({
            ...profile,
            phone: "abc21999999999"
        }).valid,
        false
    );
});

test("Telefone numerico rejeitado", () => {

    assert.equal(
        validateProfile({
            ...profile,
            phone: 21999999999
        }).valid,
        false
    );
});

test("Telefone incompleto rejeitado", () => {

    assert.equal(
        validateProfile({
            ...profile,
            phone: "219999"
        }).valid,
        false
    );
});

for (const field of [

    "_id",
    "email",
    "password",
    "passwordVersion",
    "emailVerifiedAt",
    "role",
    "active",
    "addresses",
    "customerId",
    "clientId",
    "$set"

]) {

    test("Campo protegido rejeitado: " + field, () => {

        const result = validateProfile({
            ...profile,
            [field]: "teste"
        });

        assert.equal(result.valid, false);

        assert.equal(
            result.code,
            "CUSTOMER_FIELD_NOT_ALLOWED"
        );
    });
}

test("Corpos invalidos rejeitados", () => {

    for (const body of [
        undefined,
        null,
        [],
        "",
        1
    ]) {

        assert.equal(
            validateProfile(body).valid,
            false
        );

        assert.equal(
            validateAddress(body).valid,
            false
        );
    }
});

test("Endereco valido aceito", () => {

    assert.equal(
        validateAddress(address).valid,
        true
    );
});

test("CEP normalizado", () => {

    assert.equal(
        validateAddress(address).data.zipCode,
        "21330000"
    );
});

test("CEP invalido rejeitado", () => {

    assert.equal(
        validateAddress({
            ...address,
            zipCode: "abc21330000"
        }).valid,
        false
    );
});

test("UF normalizada", () => {

    assert.equal(
        validateAddress({
            ...address,
            state: "rj"
        }).data.state,
        "RJ"
    );
});

test("UF inexistente rejeitada", () => {

    assert.equal(
        validateAddress({
            ...address,
            state: "XX"
        }).valid,
        false
    );
});

test("Campo obrigatorio ausente rejeitado", () => {

    assert.equal(
        validateAddress({
            ...address,
            street: ""
        }).valid,
        false
    );
});

test("Endereco muito longo rejeitado", () => {

    assert.equal(
        validateAddress({
            ...address,
            street: "A".repeat(161)
        }).valid,
        false
    );
});

test("Referencia muito longa rejeitada", () => {

    assert.equal(
        validateAddress({
            ...address,
            reference: "A".repeat(251)
        }).valid,
        false
    );
});

test("Rotulo padrao preservado", () => {

    assert.equal(
        validateAddress({
            ...address,
            label: ""
        }).data.label,
        "Casa"
    );
});

test("Numero sem numeracao aceito", () => {

    assert.equal(
        validateAddress({
            ...address,
            number: "s/n"
        }).valid,
        true
    );
});

test("Endereco nao aceita identificador externo", () => {

    assert.equal(
        validateAddress({
            ...address,
            _id: "507f1f77bcf86cd799439011"
        }).valid,
        false
    );
});

test("Endereco nao aceita proprietario externo", () => {

    assert.equal(
        validateAddress({
            ...address,
            clientId: "507f1f77bcf86cd799439011"
        }).valid,
        false
    );
});

test("Identificador valido aceito", () => {

    assert.equal(
        isAddressId("507f1f77bcf86cd799439011"),
        true
    );
});

test("Identificadores invalidos rejeitados", () => {

    for (const id of [

        null,

        undefined,

        123,

        "",

        "abc",

        "507f1f77bcf86cd79943901g"

    ]) {

        assert.equal(
            isAddressId(id),
            false
        );
    }
});

test("Limite de enderecos definido", () => {

    assert.equal(
        MAX_ADDRESSES,
        20
    );
});

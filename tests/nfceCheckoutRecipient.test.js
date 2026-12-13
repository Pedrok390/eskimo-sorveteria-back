
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const Checkout = require("../models/checkouts");

const {
    serializeCheckout
} = require("../services/checkout/checkoutViewService");

function fixture(cpf) {
    return new Checkout({
        client: new mongoose.Types.ObjectId(),
        store: new mongoose.Types.ObjectId(),

        requestId: "fiscal-recipient-test",
        requestHash: "test-only",

        fiscalRecipientCpf: cpf,

        customerSnapshot: {
            name: "CLIENTE FICTICIO"
        },

        cartCalculation: {},
        amountInCents: 1000,

        delivery: {
            feeInCents: 0
        }
    });
}

test("CPF fiscal valido aceito", () => {

    const checkout = fixture("12345678909");

    assert.equal(
        checkout.validateSync(
            ["fiscalRecipientCpf"]
        ),
        undefined
    );
});

test("CPF fiscal invalido rejeitado", () => {

    const checkout = fixture("11111111111");

    const result = checkout.validateSync(
        ["fiscalRecipientCpf"]
    );

    assert.ok(
        result.errors.fiscalRecipientCpf
    );
});

test("CPF fiscal exige formato normalizado", () => {

    const checkout = fixture("123.456.789-09");

    const result = checkout.validateSync(
        ["fiscalRecipientCpf"]
    );

    assert.ok(
        result.errors.fiscalRecipientCpf
    );
});

test("Checkouts antigos permanecem compativeis", () => {

    const checkout = fixture(undefined);

    assert.equal(
        checkout.fiscalRecipientCpf,
        null
    );

    assert.equal(
        checkout.validateSync(
            ["fiscalRecipientCpf"]
        ),
        undefined
    );
});

test("CPF fiscal excluido das consultas padrao", () => {

    const field = Checkout.schema.path(
        "fiscalRecipientCpf"
    );

    assert.equal(
        field.options.select,
        false
    );
});

test("CPF fiscal nao pode ser alterado", () => {

    const field = Checkout.schema.path(
        "fiscalRecipientCpf"
    );

    assert.equal(
        field.options.immutable,
        true
    );
});

test("CPF nao integra resposta publica do checkout", () => {

    const checkout = fixture("12345678909");

    const response = serializeCheckout({
        checkout,
        order: null,
        payment: null,
        attempt: null
    });

    assert.equal(
        JSON.stringify(response)
            .includes("12345678909"),
        false
    );

    assert.equal(
        Object.hasOwn(
            response,
            "fiscalRecipientCpf"
        ),
        false
    );
});

test("CPF fiscal nao modifica valor do checkout", () => {

    const checkout = fixture("12345678909");

    assert.equal(
        checkout.amountInCents,
        1000
    );
});

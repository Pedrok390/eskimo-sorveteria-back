"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
    buildHistorySaleTypeFilter
} = require("../controllers/pdvSalesHistory");

test("Todas as vendas e o filtro padrao", () => {

    assert.equal(
        buildHistorySaleTypeFilter(),
        null
    );

    assert.equal(
        buildHistorySaleTypeFilter("all"),
        null
    );
});

test("Filtro NFC-e inclui solicitacoes fiscais", () => {

    const result =
        buildHistorySaleTypeFilter("fiscal");

    assert.deepEqual(result.$or, [

        { "fiscalDocument.requested": true },

        { "fiscalDocument.issued": true }
    ]);
});

test("Filtro Pedido exclui vendas fiscais", () => {

    const result =
        buildHistorySaleTypeFilter("order");

    assert.deepEqual(result.$nor, [

        { "fiscalDocument.requested": true },

        { "fiscalDocument.issued": true }
    ]);
});

test("Tipo de venda invalido rejeitado", () => {

    assert.throws(

        () => buildHistorySaleTypeFilter("invalid"),

        { statusCode: 400 }
    );
});

test("Parametro duplicado rejeitado", () => {

    assert.throws(

        () => buildHistorySaleTypeFilter([
            "order",
            "fiscal"
        ]),

        { statusCode: 400 }
    );
});

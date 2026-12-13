
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
    buildFiscalCancellationStatus
} = require("../services/fiscal/nfceCancellationStatus");

test("Venda sem nota emitida preserva fluxo comercial", () => {

    const result =
        buildFiscalCancellationStatus({

            issued: false,

            number: null

        }, "employee");

    assert.equal(result.documentStatus, "not_issued");

    assert.equal(result.requiresFiscalReview, false);

    assert.equal(result.canCancelFiscal, false);
});

test("Nota solicitada mas nao emitida permanece sem emissao", () => {

    const result =
        buildFiscalCancellationStatus({

            requested: true,

            issued: false,

            number: null

        }, "owner");

    assert.equal(result.documentStatus, "not_issued");
});

test("Informacao fiscal ausente exige revisao", () => {

    const result =
        buildFiscalCancellationStatus(undefined, "owner");

    assert.equal(result.documentStatus, "unknown");

    assert.equal(result.requiresFiscalReview, true);
});

test("Numero sem emissao registrada exige revisao", () => {

    const result =
        buildFiscalCancellationStatus({

            issued: false,

            number: "1"

        }, "owner");

    assert.equal(result.documentStatus, "unknown");

    assert.equal(result.requiresFiscalReview, true);
});

test("Emissao registrada sem numero exige revisao", () => {

    const result =
        buildFiscalCancellationStatus({

            issued: true,

            number: null

        }, "owner");

    assert.equal(result.documentStatus, "unknown");
});

test("Registro local nao comprova autorizacao fiscal", () => {

    const result =
        buildFiscalCancellationStatus({

            issued: true,

            number: "1"

        }, "owner");

    assert.equal(result.documentStatus, "issuance_recorded");

    assert.equal(result.authorizationVerified, false);

    assert.equal(result.canCancelFiscal, false);
});

test("Funcionario nao possui permissao fiscal", () => {

    const result =
        buildFiscalCancellationStatus({

            issued: true,

            number: "1"

        }, "employee");

    assert.equal(result.ownerPermission, false);

    assert.equal(result.reason, "OWNER_REQUIRED");
});

test("Proprietario nao pode iniciar operacao real nesta etapa", () => {

    const result =
        buildFiscalCancellationStatus({

            issued: true,

            number: "1"

        }, "owner");

    assert.equal(result.ownerPermission, true);

    assert.equal(result.canCancelFiscal, false);

    assert.equal(result.emissionEnabled, false);
});

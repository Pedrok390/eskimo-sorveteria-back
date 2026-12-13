"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {

    TRUSTED_ROOTS,

    validateChainResponse

} = require(
    "../services/fiscal/certificateChain"
);

const ROOT =
    "CAA53FC6091C6951887C976E378F6EF89AA6377C55D97B6475422B71ED7E9B17";

// =====================================
// RESPOSTA FICTICIA
// =====================================

function fixture(changes = {}) {

    return {

        ok: true,

        chainValid: true,

        chainElements: 4,

        statusFlags: 0,

        statuses: [],

        leafMatches: true,

        privateKeyPresent: false,

        revocationMode: "Online",

        revocationScope: "ExcludeRoot",

        verificationFlags: "NoFlag",

        rootFingerprint256: ROOT,

        ...changes
    };
}

function reject(changes, code) {

    assert.throws(

        () => validateChainResponse(
            fixture(changes)
        ),

        { code }
    );
}

// =====================================
// TESTES DE SEGURANCA
// =====================================

test("Cadeia ICP-Brasil v5 aprovada", () => {

    const result = validateChainResponse(
        fixture()
    );

    assert.equal(result.chainVerified, true);

    assert.equal(result.revocationVerified, true);

    assert.equal(result.officialRootMatched, true);

    assert.equal(result.rootVersion, "v5");

    assert.equal(result.emissionEnabled, false);

    assert.equal(TRUSTED_ROOTS[ROOT], "v5");
});

test("Raiz desconhecida bloqueada", () => {

    reject(

        {
            rootFingerprint256: "F".repeat(64)
        },

        "FISCAL_CHAIN_ROOT_NOT_ALLOWED"
    );
});

test("Certificado revogado bloqueado", () => {

    reject(

        {
            chainValid: false,

            statusFlags: 4,

            statuses: ["Revoked"]
        },

        "FISCAL_CHAIN_REVOKED"
    );
});

test("Revogacao desconhecida bloqueada", () => {

    reject(

        {
            chainValid: false,

            statusFlags: 64,

            statuses: ["RevocationStatusUnknown"]
        },

        "FISCAL_CHAIN_REVOCATION_UNKNOWN"
    );
});

test("Revogacao offline bloqueada", () => {

    reject(

        {
            chainValid: false,

            statusFlags: 16777216,

            statuses: ["OfflineRevocation"]
        },

        "FISCAL_CHAIN_REVOCATION_UNKNOWN"
    );
});

test("Cadeia incompleta bloqueada", () => {

    reject(

        {
            chainValid: false,

            statusFlags: 65536,

            statuses: ["PartialChain"]
        },

        "FISCAL_CHAIN_UNTRUSTED"
    );
});

test("Raiz nao confiavel bloqueada", () => {

    reject(

        {
            chainValid: false,

            statusFlags: 32,

            statuses: ["UntrustedRoot"]
        },

        "FISCAL_CHAIN_UNTRUSTED"
    );
});

test("Outros erros de cadeia bloqueados", () => {

    reject(

        {
            chainValid: false,

            statusFlags: 1,

            statuses: ["NotTimeValid"]
        },

        "FISCAL_CHAIN_INVALID"
    );
});

test("Politicas inseguras bloqueadas", () => {

    for (const changes of [

        { revocationMode: "NoCheck" },

        { revocationMode: "Offline" },

        { revocationScope: "EndCertificateOnly" },

        { verificationFlags: "AllFlags" }

    ]) {

        reject(

            changes,

            "FISCAL_CHAIN_POLICY_INVALID"
        );
    }
});

test("Certificado divergente bloqueado", () => {

    reject(

        {
            leafMatches: false
        },

        "FISCAL_CHAIN_LEAF_MISMATCH"
    );
});

test("Chave privada no processo bloqueada", () => {

    reject(

        {
            privateKeyPresent: true
        },

        "FISCAL_CHAIN_PRIVATE_KEY_DETECTED"
    );
});

test("Resposta de cadeia inconsistente bloqueada", () => {

    reject(

        {
            statuses: ["Revoked"]
        },

        "FISCAL_CHAIN_INVALID"
    );

    reject(

        {
            statusFlags: -1
        },

        "FISCAL_CHAIN_RESPONSE_INVALID"
    );

    reject(

        {
            rootFingerprint256: "INVALID"
        },

        "FISCAL_CHAIN_RESPONSE_INVALID"
    );
});

test("Cadeia com apenas um elemento bloqueada", () => {

    reject(

        {
            chainElements: 1
        },

        "FISCAL_CHAIN_INVALID"
    );
});

test("Campos adicionais nao retornados", () => {

    const result = validateChainResponse(

        fixture({

            password: "SECRET",

            pfx: "SECRET",

            rootDer: "SECRET"
        })
    );

    assert.equal(
        result.password,
        undefined
    );

    assert.equal(
        result.pfx,
        undefined
    );

    assert.equal(
        result.rootDer,
        undefined
    );

    assert.ok(

        !JSON.stringify(result)
            .includes("SECRET")
    );
});

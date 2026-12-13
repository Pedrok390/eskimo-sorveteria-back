"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {

    SECURITY_POLICY_VERSION,

    createSecurityEvidence,

    validateSecurityEvidence,

    serializeSecurityEvidence

} = require(
    "../services/fiscal/verificationSecurityEvidence"
);

// =====================================
// DADOS FICTICIOS
// =====================================

const ROOT =
    "CAA53FC6091C6951887C976E378F6EF89AA6377C55D97B6475422B71ED7E9B17";

const NOW = Date.UTC(
    2026, 11, 11, 18, 0, 0
);

function approval(changes = {}) {

    return {

        chainVerified: true,

        revocationVerified: true,

        officialRootMatched: true,

        rootVersion: "v5",

        rootFingerprint256: ROOT,

        chainElements: 4,

        revocationMode: "Online",

        emissionEnabled: false,

        ...changes
    };
}

function evidence(changes = {}) {

    return {

        ...createSecurityEvidence(
            approval(),
            NOW - 1000
        ),

        ...changes
    };
}

function context(changes = {}) {

    return {

        createdAt:
            new Date(NOW),

        now:
            NOW + 1000,

        ...changes
    };
}

// =====================================
// TESTES DE SEGURANCA
// =====================================

test("Evidencia de seguranca valida", () => {

    const result = evidence();

    assert.equal(

        result.policyVersion,

        SECURITY_POLICY_VERSION
    );

    assert.equal(

        validateSecurityEvidence(
            result,
            context()
        ),

        true
    );
});

test("Aprovacao sem verificacao da cadeia rejeitada", () => {

    assert.throws(

        () => createSecurityEvidence(

            approval({
                chainVerified: false
            }),

            NOW
        ),

        {
            code:
                "FISCAL_CHAIN_APPROVAL_INVALID"
        }
    );
});

test("Aprovacao sem verificacao de revogacao rejeitada", () => {

    assert.throws(

        () => createSecurityEvidence(

            approval({
                revocationVerified: false
            }),

            NOW
        )
    );
});

test("Raiz desconhecida nao pode gerar evidencia", () => {

    assert.throws(

        () => createSecurityEvidence(

            approval({

                rootFingerprint256:
                    "F".repeat(64)
            }),

            NOW
        )
    );
});

test("Auditoria antiga sem evidencia nao aprovada", () => {

    for (const value of [

        null,

        undefined,

        {}
    ]) {

        assert.equal(

            validateSecurityEvidence(
                value,
                context()
            ),

            false
        );
    }
});

test("Politica de seguranca desconhecida rejeitada", () => {

    assert.equal(

        validateSecurityEvidence(

            evidence({
                policyVersion: 0
            }),

            context()
        ),

        false
    );
});

test("Evidencia posterior a auditoria rejeitada", () => {

    assert.equal(

        validateSecurityEvidence(

            evidence({

                checkedAt:
                    new Date(
                        NOW + 500
                    ).toISOString()
            }),

            context()
        ),

        false
    );
});

test("Auditoria com data futura rejeitada", () => {

    assert.equal(

        validateSecurityEvidence(

            evidence(),

            context({

                createdAt:
                    new Date(NOW + 5000)
            })
        ),

        false
    );
});

test("Data de verificacao inconsistente rejeitada", () => {

    for (const value of [

        null,

        "",

        "INVALID",

        "2026-02-30T10:00:00.000Z"
    ]) {

        assert.equal(

            validateSecurityEvidence(

                evidence({
                    checkedAt: value
                }),

                context()
            ),

            false
        );
    }
});

test("Campos confidenciais nao incorporados na evidencia", () => {

    const result =
        createSecurityEvidence(

            approval({

                password: "SECRET",

                pfx: "SECRET",

                privateKey: "SECRET"
            }),

            NOW - 1000
        );

    assert.equal(result.password, undefined);

    assert.equal(result.pfx, undefined);

    assert.equal(result.privateKey, undefined);

    assert.ok(

        !JSON.stringify(result)
            .includes("SECRET")
    );
});

test("Evidencia armazenada com campos adicionais rejeitada", () => {

    assert.equal(

        validateSecurityEvidence(

            evidence({

                password: "SECRET"
            }),

            context()
        ),

        false
    );
});

test("Serializacao aceita data recuperada do MongoDB", () => {

    const value = evidence();

    value.checkedAt =
        new Date(value.checkedAt);

    const result =
        serializeSecurityEvidence(

            value,

            context()
        );

    assert.deepEqual(

        result,

        evidence()
    );
});

test("Serializacao invalida nao retorna aprovacao", () => {

    assert.equal(

        serializeSecurityEvidence(

            evidence({

                revocationVerified: false
            }),

            context()
        ),

        null
    );
});

test("Evidencia incompleta rejeitada", () => {

    const value = evidence();

    delete value.officialRootMatched;

    assert.equal(

        validateSecurityEvidence(

            value,

            context()
        ),

        false
    );
});

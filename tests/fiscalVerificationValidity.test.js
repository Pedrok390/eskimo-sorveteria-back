"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {

    RECHECK_AFTER,

    evaluateVerificationValidity

} = require(
    "../services/fiscal/verificationValidity"
);

const {

    createVerificationReadService

} = require(
    "../services/fiscal/verificationRead"
);

// =====================================
// DADOS FICTICIOS
// =====================================

const STORE = "aaaaaaaaaaaaaaaaaaaaaaaa";

const HOUR = 60 * 60 * 1000;

const DAY = 24 * HOUR;

const NOW = Date.UTC(
    2026, 11, 11, 18, 0, 0
);

function fixture(now = NOW) {

    return {

        kind: "automatic",

        matches: true,

        now,

        record: {

            _id: "bbbbbbbbbbbbbbbbbbbbbbbb",

            store: STORE,

            performedBy: STORE,

            kind: "automatic",

            outcome: "passed",

            environment: "homologation",

            documentModel: 65,

            ownershipVerified: true,

            serviceCode: 107,

            failureCode: null,

            issuerRevision: "a".repeat(64),

            certificateRevision: "b".repeat(64),

            createdAt: new Date(
                now - HOUR
            )
        },

        snapshot: {

            storeId: STORE,

            issuerRevision: "a".repeat(64),

            certificateRevision: "b".repeat(64),

            certificateValidity: {

                status: "pending_verification",

                validFrom: new Date(
                    now - 90 * DAY
                ),

                validTo: new Date(
                    now + 90 * DAY
                )
            }
        }
    };
}

function evaluate(input) {

    return evaluateFixtureValidity(
        input
    );
}

function manualFixture() {

    const input = fixture();

    input.kind = "registration_cisc";

    input.record = {

        ...input.record,

        kind: "registration_cisc",

        outcome: "confirmed",

        environment: null,

        documentModel: null,

        evidenceAt: new Date(NOW - DAY)
    };

    return input;
}

// =====================================
// TESTES DE VALIDADE
// =====================================

test("Verificacao inexistente fica pendente", () => {

    const input = fixture();

    input.record = null;

    assert.equal(
        evaluate(input).state,
        "pending"
    );
});

test("Snapshot divergente nao permanece atual", () => {

    const input = fixture();

    input.matches = false;

    assert.equal(
        evaluate(input).state,
        "outdated"
    );
});

test("Resultado negativo nao pode ser aprovado", () => {

    const input = fixture();

    input.record.outcome =
        "service_unavailable";

    assert.equal(
        evaluate(input).current,
        false
    );
});

test("Verificacao automatica dentro do prazo", () => {

    const input = fixture();

    const result = evaluate(input);

    assert.equal(result.state, "current");

    assert.equal(result.current, true);

    assert.equal(

        result.validUntil,

        new Date(
            NOW + 23 * HOUR
        ).toISOString()
    );
});

test("Verificacao automatica vence em 24 horas", () => {

    const input = fixture();

    input.record.createdAt =
        new Date(NOW - DAY);

    assert.equal(
        evaluate(input).state,
        "expired"
    );
});

test("Validade limitada pelo vencimento do certificado", () => {

    const input = fixture();

    input.snapshot.certificateValidity.validTo =
        new Date(NOW + HOUR);

    const result = evaluate(input);

    assert.equal(result.current, true);

    assert.equal(

        result.validUntil,

        new Date(NOW + HOUR).toISOString()
    );
});

test("Certificados invalidos impedem validade atual", () => {

    for (const changes of [

        {
            status: "disabled"
        },

        {
            status: "revoked"
        },

        {
            validTo: new Date(NOW)
        },

        {
            validFrom: new Date(NOW + DAY)
        }

    ]) {

        const input = fixture();

        Object.assign(

            input.snapshot.certificateValidity,

            changes
        );

        assert.equal(

            evaluate(input).state,

            "certificate_invalid"
        );
    }
});

test("Metadados ausentes impedem validade atual", () => {

    const input = fixture();

    delete input.snapshot.certificateValidity;

    assert.equal(

        evaluate(input).state,

        "certificate_invalid"
    );
});

test("Registro automatico com data futura rejeitado", () => {

    const input = fixture();

    input.record.createdAt =
        new Date(NOW + DAY);

    assert.equal(

        evaluate(input).state,

        "invalid_timestamp"
    );
});

test("Conferencia manual utiliza data da evidencia", () => {

    const input = manualFixture();

    const result = evaluate(input);

    assert.equal(result.current, true);

    assert.equal(

        result.validUntil,

        new Date(

            NOW - DAY +

            RECHECK_AFTER.registration_cisc

        ).toISOString()
    );
});

test("Registro recente nao renova evidencia antiga", () => {

    const input = manualFixture();

    input.record.evidenceAt =
        new Date(NOW - 31 * DAY);

    assert.equal(
        evaluate(input).state,
        "expired"
    );
});

test("Evidencia posterior ao registro rejeitada", () => {

    const input = manualFixture();

    input.record.evidenceAt =
        new Date(NOW);

    assert.equal(

        evaluate(input).state,

        "invalid_timestamp"
    );
});

test("Ambiente divergente impede validade", () => {

    const automatic = fixture();

    automatic.record.environment =
        "production";

    assert.equal(

        evaluate(automatic).state,

        "invalid_record"
    );

    const manual = manualFixture();

    manual.record.environment =
        "production";

    assert.equal(

        evaluate(manual).state,

        "invalid_record"
    );
});

// =====================================
// INTEGRACAO COM CONSULTA FISCAL
// =====================================

test("Historico aprovado nao significa verificacao atual", async () => {

    const input = fixture(Date.now());

    input.record.createdAt =
        new Date(input.now - 25 * HOUR);

    const service =
        createFixtureReadService({

            guard() {},

            async snapshotReader() {

                return input.snapshot;
            },

            async latestReader(storeId, kind) {

                assert.equal(storeId, STORE);

                return kind === "automatic"
                    ? input.record
                    : null;
            },

            async historyReader() {

                return [input.record];
            }
        });

    const result =
        await service.getStatus(STORE);

    const automatic =
        result.checks.automatic;

    assert.equal(

        automatic.latest.outcome,

        "passed"
    );

    assert.equal(

        automatic.matchesCurrentSnapshot,

        true
    );

    assert.equal(

        automatic.validity.state,

        "expired"
    );

    assert.equal(

        automatic.validity.current,

        false
    );

    assert.equal(

        result.emissionEnabled,

        false
    );

    assert.equal(

        result.usableForEmission,

        false
    );
});


// =====================================
// EVIDENCIAS FICTICIAS PARA TESTES
// =====================================

const {

    createSecurityEvidence

} = require(
    "../services/fiscal/verificationSecurityEvidence"
);

function validSecurityFixture(checkedAt) {

    return createSecurityEvidence({

        chainVerified: true,

        revocationVerified: true,

        officialRootMatched: true,

        rootVersion: "v5",

        rootFingerprint256:
            "CAA53FC6091C6951887C976E378F6EF89AA6377C55D97B6475422B71ED7E9B17",

        chainElements: 4,

        revocationMode: "Online",

        emissionEnabled: false

    }, checkedAt);
}

// =====================================
// ATUALIZAR REGISTRO FICTICIO
// =====================================

function withFixtureEvidence(record) {

    if (

        !record ||

        record.kind !== "automatic" ||

        Object.hasOwn(
            record,
            "securityEvidence"
        )

    ) {

        return record;
    }

    const time =
        new Date(
            record.createdAt
        ).getTime();

    if (!Number.isFinite(time)) {

        return record;
    }

    return {

        ...record,

        securityEvidence:
            validSecurityFixture(time)
    };
}

function evaluateFixtureValidity(input) {

    return evaluateVerificationValidity({

        ...input,

        record:
            withFixtureEvidence(
                input.record
            )
    });
}

function createFixtureReadService(options) {

    const reader =
        options.latestReader;

    return createVerificationReadService({

        ...options,

        async latestReader(...args) {

            const record =
                await reader(...args);

            return withFixtureEvidence(
                record
            );
        }
    });
}

// =====================================
// TESTES DA NOVA POLITICA
// =====================================

function securityValidityFixture() {

    const now = Date.UTC(
        2026, 11, 11, 18, 0, 0
    );

    const storeId =
        "aaaaaaaaaaaaaaaaaaaaaaaa";

    const record = {

        _id:
            "bbbbbbbbbbbbbbbbbbbbbbbb",

        store: storeId,

        performedBy: storeId,

        kind: "automatic",

        outcome: "passed",

        environment: "homologation",

        documentModel: 65,

        ownershipVerified: true,

        serviceCode: 107,

        failureCode: null,

        evidenceAt: null,

        issuerRevision:
            "a".repeat(64),

        certificateRevision:
            "b".repeat(64),

        createdAt:
            new Date(now - 60000),

        securityEvidence:
            validSecurityFixture(
                now - 120000
            )
    };

    const snapshot = {

        storeId,

        issuerRevision:
            record.issuerRevision,

        certificateRevision:
            record.certificateRevision,

        certificateValidity: {

            status:
                "pending_verification",

            validFrom:
                new Date(
                    now - 86400000
                ),

            validTo:
                new Date(
                    now + 86400000 * 30
                )
        }
    };

    return {

        kind: "automatic",

        record,

        snapshot,

        matches: true,

        now
    };
}

// =====================================
// APROVACOES HISTORICAS
// =====================================

test("Aprovacao historica sem evidencia nao permanece vigente", () => {

    const input =
        securityValidityFixture();

    delete input.record.securityEvidence;

    const result =
        evaluateVerificationValidity(input);

    assert.equal(

        result.state,

        "invalid_record"
    );

    assert.equal(
        result.current,
        false
    );

    assert.equal(
        result.validUntil,
        null
    );

    // O resultado historico permanece intacto.

    assert.equal(

        input.record.outcome,

        "passed"
    );
});

// =====================================
// NOVAS APROVACOES
// =====================================

test("Nova aprovacao com evidencia valida permanece vigente", () => {

    const input =
        securityValidityFixture();

    const result =
        evaluateVerificationValidity(input);

    assert.equal(

        result.state,

        "current"
    );

    assert.equal(
        result.current,
        true
    );
});

test("Evidencia de seguranca invalida impede aprovacao", () => {

    for (const changes of [

        { policyVersion: 0 },

        { chainVerified: false },

        { revocationVerified: false },

        { officialRootMatched: false },

        { rootFingerprint256: "F".repeat(64) },

        { revocationMode: "Offline" }

    ]) {

        const input =
            securityValidityFixture();

        Object.assign(

            input.record.securityEvidence,

            changes
        );

        const result =
            evaluateVerificationValidity(
                input
            );

        assert.equal(

            result.state,

            "invalid_record"
        );

        assert.equal(

            result.current,

            false
        );
    }
});

// =====================================
// VALIDADE DA EVIDENCIA
// =====================================

test("Prazo contado desde a validacao da cadeia", () => {

    const input =
        securityValidityFixture();

    const expected = new Date(

        Date.parse(
            input.record.securityEvidence.checkedAt
        ) + 86400000

    ).toISOString();

    const result =
        evaluateVerificationValidity(input);

    assert.equal(

        result.validUntil,

        expected
    );
});

test("Evidencia vence exatamente em 24 horas", () => {

    const input =
        securityValidityFixture();

    const checkedAt =

        input.now - 86400000;

    input.record.securityEvidence =
        validSecurityFixture(checkedAt);

    const result =
        evaluateVerificationValidity(input);

    assert.equal(

        result.state,

        "expired"
    );

    assert.equal(

        result.current,

        false
    );

    assert.equal(

        result.validUntil,

        new Date(input.now).toISOString()
    );
});

test("Evidencia posterior a auditoria impede aprovacao", () => {

    const input =
        securityValidityFixture();

    input.record.securityEvidence =
        validSecurityFixture(
            input.now
        );

    const result =
        evaluateVerificationValidity(input);

    assert.equal(

        result.state,

        "invalid_record"
    );

    assert.equal(
        result.current,
        false
    );
});

test("Vencimento do certificado continua limitando validade", () => {

    const input =
        securityValidityFixture();

    const certificateDeadline =
        new Date(
            input.now + 60000
        );

    input.snapshot.certificateValidity.validTo =
        certificateDeadline;

    const result =
        evaluateVerificationValidity(input);

    assert.equal(

        result.validUntil,

        certificateDeadline.toISOString()
    );
});

test("Alteracao cadastral invalida evidencia anteriormente aprovada", () => {

    const input =
        securityValidityFixture();

    input.matches = false;

    const result =
        evaluateVerificationValidity(input);

    assert.equal(

        result.state,

        "outdated"
    );

    assert.equal(
        result.current,
        false
    );
});

// =====================================
// CONFERENCIAS MANUAIS
// =====================================

test("Conferencia manual continua independente da cadeia", () => {

    const input =
        securityValidityFixture();

    input.kind =
        "registration_cisc";

    input.record = {

        ...input.record,

        kind: "registration_cisc",

        outcome: "confirmed",

        environment: null,

        documentModel: null,

        certificateRevision: null,

        ownershipVerified: null,

        serviceCode: null,

        securityEvidence: null,

        evidenceAt:
            new Date(
                input.now - 120000
            )
    };

    const result =
        evaluateVerificationValidity(input);

    assert.equal(

        result.state,

        "current"
    );

    assert.equal(
        result.current,
        true
    );
});

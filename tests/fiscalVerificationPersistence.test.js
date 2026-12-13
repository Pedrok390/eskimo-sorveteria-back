"use strict";

const {

    createSecurityEvidence

} = require(
    "../services/fiscal/verificationSecurityEvidence"
);

const FiscalVerificationAudit = require(
    "../models/fiscalVerificationAudits"
);

function testSecurityEvidence() {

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
    });
}

const test = require("node:test");
const assert = require("node:assert/strict");

const {
    createVerificationAuditService
} = require(
    "../services/fiscal/verificationAudit"
);

const {
    createCertificateAccess
} = require(
    "../services/fiscal/certificateAccess"
);

const STORE = "aaaaaaaaaaaaaaaaaaaaaaaa";

const OWNER = "bbbbbbbbbbbbbbbbbbbbbbbb";

const INPUT = {
    storeId: STORE,
    actorId: OWNER
};

function fixture() {

    const state = {

        allowed: true,

        environmentAllowed: true,

        writes: [],

        verificationCalls: 0,

        snapshot: {

            storeId: STORE,

            issuerRevision: "a".repeat(64),

            certificateRevision: "b".repeat(64)
        },

        result: {

            securityEvidence:
                testSecurityEvidence(),

            environment: "homologation",

            documentModel: 65,

            ownershipVerified: true,

            serviceOperational: true,

            serviceStatus: {
                cStat: 107,
                tpAmb: 2,
                cUF: 33
            },

            emissionEnabled: false
        },

        verifyError: null,

        changeDuringVerification: false,

        appendError: false
    };

    const service =
        createVerificationAuditService({

            guard() {

                if (!state.environmentAllowed) {

                    throw Object.assign(
                        new Error(),
                        { code: "ENVIRONMENT_BLOCKED" }
                    );
                }
            },

            async authorize(actorId) {

                assert.equal(actorId, OWNER);

                return state.allowed;
            },

            async readSnapshot(storeId, automatic) {

                assert.equal(storeId, STORE);

                return {

                    ...state.snapshot,

                    certificateRevision:
                        automatic
                            ? state.snapshot.certificateRevision
                            : null
                };
            },

            async verify(storeId, snapshot) {

                assert.equal(storeId, STORE);

                assert.deepEqual(
                    snapshot,
                    state.snapshot
                );

                state.verificationCalls++;

                if (state.changeDuringVerification) {

                    state.snapshot.certificateRevision =
                        "c".repeat(64);
                }

                if (state.verifyError) {

                    throw Object.assign(
                        new Error("SECRET"),
                        { code: state.verifyError }
                    );
                }

                return state.result;
            },

            async append(data) {

                if (state.appendError) {
                    throw new Error("PERSISTENCE_FAILED");
                }

                state.writes.push(data);

                return {

                    _id: "dddddddddddddddddddddddd",

                    ...data,

                    createdAt: new Date()
                };
            }
        });

    return { state, service };
}

function manualInput(changes = {}) {

    return {

        ...INPUT,

        kind: "registration_cisc",

        outcome: "confirmed",

        expectedIssuerRevision: "a".repeat(64),

        evidenceAt: new Date().toISOString(),

        ...changes
    };
}

// =====================================
// VERIFICACOES AUTOMATICAS
// =====================================

test("Verificacao automatica persistida", async () => {

    const { state, service } = fixture();

    const result =
        await service.runAutomatic(INPUT);

    assert.equal(result.outcome, "passed");
    assert.equal(result.serviceCode, 107);
    assert.equal(result.emissionEnabled, false);
    assert.equal(state.writes.length, 1);
    assert.equal(state.writes[0].performedBy, OWNER);
});

test("Titularidade divergente persistida", async () => {

    const { state, service } = fixture();

    state.result.ownershipVerified = false;
    state.result.serviceOperational = false;
    state.result.serviceStatus = null;

    const result =
        await service.runAutomatic(INPUT);

    assert.equal(
        result.outcome,
        "ownership_mismatch"
    );

    assert.equal(result.serviceCode, null);
});

test("Indisponibilidade SEFAZ persistida", async () => {

    const { state, service } = fixture();

    state.result.serviceOperational = false;
    state.result.serviceStatus.cStat = 108;

    const result =
        await service.runAutomatic(INPUT);

    assert.equal(
        result.outcome,
        "service_unavailable"
    );
});

test("Falha de execucao persistida sem detalhes", async () => {

    const { state, service } = fixture();

    state.verifyError = "ACBR_WORKER_TIMEOUT";

    const result =
        await service.runAutomatic(INPUT);

    assert.equal(result.outcome, "error");

    assert.equal(
        result.failureCode,
        "execution_failed"
    );

    assert.ok(
        !JSON.stringify(result).includes("SECRET")
    );
});

test("Versao divergente durante acesso bloqueada", async () => {

    const { state, service } = fixture();

    state.verifyError = "FISCAL_SNAPSHOT_CHANGED";

    const result =
        await service.runAutomatic(INPUT);

    assert.equal(result.outcome, "error");

    assert.equal(
        result.failureCode,
        "snapshot_changed"
    );
});

test("Alteracao durante verificacao impede aprovacao", async () => {

    const { state, service } = fixture();

    state.changeDuringVerification = true;

    const result =
        await service.runAutomatic(INPUT);

    assert.equal(result.outcome, "error");

    assert.equal(
        result.failureCode,
        "snapshot_changed"
    );

    assert.equal(
        result.certificateRevision,
        "b".repeat(64)
    );
});

test("Verificacao ocupada nao gera auditoria falsa", async () => {

    const { state, service } = fixture();

    state.verifyError = "FISCAL_VERIFICATION_BUSY";

    await assert.rejects(

        service.runAutomatic(INPUT),

        { code: "FISCAL_VERIFICATION_BUSY" }
    );

    assert.equal(state.writes.length, 0);
});

// =====================================
// VERIFICACOES MANUAIS
// =====================================

test("Conferencia manual CISC persistida", async () => {

    const { state, service } = fixture();

    const result =
        await service.recordManual(manualInput());

    assert.equal(result.outcome, "confirmed");

    assert.equal(result.certificateRevision, null);

    assert.equal(state.verificationCalls, 0);
});

test("Credenciamentos registrados separadamente", async () => {

    const { state, service } = fixture();

    const hom = await service.recordManual(

        manualInput({
            kind: "credential_homologation_ccc"
        })
    );

    const prod = await service.recordManual(

        manualInput({
            kind: "credential_production_ccc"
        })
    );

    assert.equal(hom.environment, "homologation");

    assert.equal(prod.environment, "production");

    assert.equal(state.writes.length, 2);

    assert.equal(state.verificationCalls, 0);
});

test("Conferencia com cadastro antigo bloqueada", async () => {

    const { state, service } = fixture();

    await assert.rejects(

        service.recordManual(
            manualInput({
                expectedIssuerRevision: "f".repeat(64)
            })
        ),

        { code: "FISCAL_SNAPSHOT_CHANGED" }
    );

    assert.equal(state.writes.length, 0);
});

test("Conferencia com data futura bloqueada", async () => {

    const { state, service } = fixture();

    await assert.rejects(

        service.recordManual(

            manualInput({

                evidenceAt: new Date(
                    Date.now() + 86400000
                ).toISOString()
            })
        ),

        { code: "FISCAL_AUDIT_EVIDENCE_DATE_INVALID" }
    );

    assert.equal(state.writes.length, 0);
});

// =====================================
// SEGURANCA
// =====================================

test("Usuario sem permissao bloqueado", async () => {

    const { state, service } = fixture();

    state.allowed = false;

    await assert.rejects(

        service.runAutomatic(INPUT),

        { code: "FISCAL_AUDIT_FORBIDDEN" }
    );

    assert.equal(state.verificationCalls, 0);
    assert.equal(state.writes.length, 0);
});

test("Ambiente proibido bloqueado", async () => {

    const { state, service } = fixture();

    state.environmentAllowed = false;

    await assert.rejects(

        service.runAutomatic(INPUT),

        { code: "ENVIRONMENT_BLOCKED" }
    );

    assert.equal(state.verificationCalls, 0);
    assert.equal(state.writes.length, 0);
});

test("Falha na persistencia nao retorna aprovacao", async () => {

    const { state, service } = fixture();

    state.appendError = true;

    await assert.rejects(
        service.runAutomatic(INPUT)
    );

    assert.equal(state.writes.length, 0);

    state.appendError = false;

    const result =
        await service.runAutomatic(INPUT);

    assert.equal(result.outcome, "passed");
});

test("Campos confidenciais nao aceitos manualmente", async () => {

    const { state, service } = fixture();

    await assert.rejects(

        service.recordManual(

            manualInput({
                password: "SECRET"
            })
        ),

        { code: "FISCAL_AUDIT_INPUT_INVALID" }
    );

    assert.equal(state.writes.length, 0);
});


// =====================================
// PERSISTENCIA DA SEGURANCA FISCAL
// =====================================

test("Evidencia de seguranca persistida e serializada", async () => {

    const { state, service } = fixture();

    const result =
        await service.runAutomatic(INPUT);

    assert.equal(result.outcome, "passed");

    assert.deepEqual(

        state.writes[0].securityEvidence,

        state.result.securityEvidence
    );

    assert.deepEqual(

        result.securityEvidence,

        state.result.securityEvidence
    );

    assert.equal(

        result.securityEvidence.policyVersion,

        1
    );
});

test("Resultado automatico sem evidencia nao aprovado", async () => {

    const { state, service } = fixture();

    delete state.result.securityEvidence;

    const result =
        await service.runAutomatic(INPUT);

    assert.equal(result.outcome, "error");

    assert.equal(

        result.failureCode,

        "execution_failed"
    );

    assert.equal(

        result.securityEvidence,

        null
    );
});

test("Evidencia de seguranca divergente bloqueada", async () => {

    for (const changes of [

        { chainVerified: false },

        { revocationVerified: false },

        { officialRootMatched: false },

        { policyVersion: 0 },

        { rootFingerprint256: "F".repeat(64) },

        { password: "SECRET" }

    ]) {

        const { state, service } = fixture();

        Object.assign(

            state.result.securityEvidence,

            changes
        );

        const result =
            await service.runAutomatic(INPUT);

        assert.equal(result.outcome, "error");

        assert.equal(
            result.securityEvidence,
            null
        );

        assert.ok(

            !JSON.stringify(result).includes("SECRET")
        );
    }
});

test("Alteracao de snapshot descarta evidencia", async () => {

    const { state, service } = fixture();

    state.changeDuringVerification = true;

    const result =
        await service.runAutomatic(INPUT);

    assert.equal(result.outcome, "error");

    assert.equal(

        result.failureCode,

        "snapshot_changed"
    );

    assert.equal(

        result.securityEvidence,

        null
    );

    assert.equal(

        state.writes[0].securityEvidence,

        null
    );
});

test("Conferencia manual nao recebe evidencia do certificado", async () => {

    const { state, service } = fixture();

    const result =
        await service.recordManual(
            manualInput()
        );

    assert.equal(result.outcome, "confirmed");

    assert.equal(
        result.securityEvidence,
        null
    );

    assert.equal(
        state.verificationCalls,
        0
    );
});

test("Modelo MongoDB aceita evidencia valida", async () => {

    const { state, service } = fixture();

    await service.runAutomatic(INPUT);

    const document =
        new FiscalVerificationAudit(
            state.writes[0]
        );

    await document.validate();

    assert.equal(

        document.securityEvidence.policyVersion,

        1
    );

    assert.ok(

        document.securityEvidence.checkedAt
            instanceof Date
    );

    assert.equal(

        document.securityEvidence._id,

        undefined
    );
});

test("Modelo MongoDB rejeita evidencia inconsistente", async () => {

    const { state, service } = fixture();

    await service.runAutomatic(INPUT);

    const document =
        new FiscalVerificationAudit({

            ...state.writes[0],

            securityEvidence: {

                ...state.writes[0].securityEvidence,

                revocationVerified: false
            }
        });

    await assert.rejects(
        document.validate()
    );
});

test("Modelo rejeita evidencia em conferencia manual", async () => {

    const { state, service } = fixture();

    await service.recordManual(
        manualInput()
    );

    const document =
        new FiscalVerificationAudit({

            ...state.writes[0],

            securityEvidence:
                testSecurityEvidence()
        });

    await assert.rejects(
        document.validate()
    );
});


// =====================================
// PROTECAO FINAL DA AUDITORIA
// =====================================

test("Modelo exige evidencia em novos resultados automaticos", async () => {

    const scenarios = [

        {

            outcome: "passed",

            ownershipVerified: true,

            serviceCode: 107
        },

        {

            outcome: "ownership_mismatch",

            ownershipVerified: false,

            serviceCode: null
        },

        {

            outcome: "service_unavailable",

            ownershipVerified: true,

            serviceCode: 108
        }
    ];

    for (const scenario of scenarios) {

        const { state, service } = fixture();

        await service.runAutomatic(INPUT);

        const document =
            new FiscalVerificationAudit({

                ...state.writes[0],

                ...scenario,

                securityEvidence: null
            });

        await assert.rejects(

            document.validate(),

            error => Boolean(
                error.errors?.securityEvidence
            )
        );
    }
});

test("Auditoria historica sem evidencia continua legivel", async () => {

    const { state, service } = fixture();

    await service.runAutomatic(INPUT);

    const legacy = {

        _id: "dddddddddddddddddddddddd",

        ...state.writes[0],

        createdAt: new Date()
    };

    delete legacy.securityEvidence;

    const document =
        FiscalVerificationAudit.hydrate(
            legacy
        );

    assert.equal(document.isNew, false);

    assert.equal(document.outcome, "passed");

    assert.equal(document.securityEvidence, null);

    await document.validate();
});

test("Evidencia vencida impede nova auditoria pelo servico", async () => {

    const { state, service } = fixture();

    state.result.securityEvidence.checkedAt =
        new Date(

            Date.now() - 86400000 - 1000

        ).toISOString();

    const result =
        await service.runAutomatic(INPUT);

    assert.equal(result.outcome, "error");

    assert.equal(
        result.failureCode,
        "execution_failed"
    );

    assert.equal(
        result.securityEvidence,
        null
    );

    assert.equal(
        state.writes.length,
        1
    );
});

test("Modelo rejeita evidencia vencida em nova auditoria", async () => {

    const { state, service } = fixture();

    await service.runAutomatic(INPUT);

    const document =
        new FiscalVerificationAudit({

            ...state.writes[0],

            securityEvidence: {

                ...state.writes[0].securityEvidence,

                checkedAt: new Date(

                    Date.now() - 86400000 - 1000
                )
            }
        });

    await assert.rejects(

        document.validate(),

        error => Boolean(
            error.errors?.securityEvidence
        )
    );
});

test("Evidencia de seguranca vence exatamente em 24 horas", () => {

    const {

        validateFreshSecurityEvidence

    } = require(
        "../services/fiscal/verificationSecurityEvidence"
    );

    const evidence =
        testSecurityEvidence();

    const checkedAt =
        Date.parse(
            evidence.checkedAt
        );

    const context = {

        createdAt:
            new Date(checkedAt + 1000),

        now:
            checkedAt + 86400000 - 1
    };

    assert.equal(

        validateFreshSecurityEvidence(

            evidence,

            context
        ),

        true
    );

    assert.equal(

        validateFreshSecurityEvidence(

            evidence,

            {

                ...context,

                now: checkedAt + 86400000
            }
        ),

        false
    );
});

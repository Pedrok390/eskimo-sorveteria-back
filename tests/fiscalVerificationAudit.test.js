"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const FiscalVerificationAudit = require(
    "../models/fiscalVerificationAudits"
);

const {

    createVerificationSnapshot,

    matchesVerificationSnapshot

} = require(
    "../services/fiscal/verificationSnapshot"
);

// =====================================
// DADOS FICTICIOS
// =====================================

const STORE = "aaaaaaaaaaaaaaaaaaaaaaaa";

const OWNER = "bbbbbbbbbbbbbbbbbbbbbbbb";

function fixture() {

    return {

        issuer: {

            _id: "cccccccccccccccccccccccc",

            store: STORE,

            __v: 0,

            updatedAt: new Date(),

            cnpj: "11222333000181",

            legalName: "EMPRESA TESTE LTDA",

            tradeName: "TESTE",

            stateRegistration: "12345678",

            taxRegime: 1,

            address: {

                street: "Rua Teste",

                number: "100",

                complement: "",

                neighborhood: "Bairro Teste",

                city: "Rio de Janeiro",

                cityCode: "3304557",

                state: "RJ",

                zipCode: "23000000"
            }
        },

        certificate: {

            _id: "dddddddddddddddddddddddd",

            store: STORE,

            __v: 0,

            updatedAt: new Date(),

            environment: "homologation",

            certificateType: "A1",

            status: "pending_verification",

            metadata: {

                fingerprint256: "FICTITIOUS",

                serialNumber: "AABB1234",

                validFrom:
                    new Date(Date.now() - 86400000),

                validTo:
                    new Date(Date.now() + 86400000)
            }
        }
    };
}

// =====================================
// SIMULAR AUDITORIA AUTOMATICA
// =====================================

function automaticData() {

    const snapshot =
        createVerificationSnapshot(fixture());

    return {

        store: STORE,

        performedBy: OWNER,

        kind: "automatic",

        outcome: "passed",

        issuerRevision:
            snapshot.issuerRevision,

        certificateRevision:
            snapshot.certificateRevision,

        environment: "homologation",

        documentModel: 65,

        ownershipVerified: true,

        serviceCode: 107
    };
}

// =====================================
// SIMULAR AUDITORIA MANUAL
// =====================================

function manualData() {

    const snapshot =
        createVerificationSnapshot(fixture());

    return {

        store: STORE,

        performedBy: OWNER,

        kind: "registration_cisc",

        outcome: "confirmed",

        issuerRevision:
            snapshot.issuerRevision,

        evidenceAt: new Date()
    };
}

// =====================================
// IDENTIFICADORES DE VERSAO
// =====================================

test("Snapshot fiscal deterministico", () => {

    const data = fixture();

    assert.deepEqual(

        createVerificationSnapshot(data),

        createVerificationSnapshot(data)
    );
});

test("Alteracao de CNPJ invalida correspondencia", () => {

    const data = fixture();

    const before =
        createVerificationSnapshot(data);

    data.issuer.cnpj = "11444777000161";

    const after =
        createVerificationSnapshot(data);

    assert.notEqual(

        before.issuerRevision,

        after.issuerRevision
    );
});

test("Alteracao de endereco invalida correspondencia", () => {

    const data = fixture();

    const before =
        createVerificationSnapshot(data);

    data.issuer.address.number = "200";

    const after =
        createVerificationSnapshot(data);

    assert.notEqual(

        before.issuerRevision,

        after.issuerRevision
    );
});

test("Substituicao do certificado altera snapshot", () => {

    const data = fixture();

    const before =
        createVerificationSnapshot(data);

    data.certificate.__v++;

    data.certificate.metadata.fingerprint256 =
        "NEW-FINGERPRINT";

    const after =
        createVerificationSnapshot(data);

    assert.notEqual(

        before.certificateRevision,

        after.certificateRevision
    );

    assert.equal(

        before.issuerRevision,

        after.issuerRevision
    );
});

test("Certificado desabilitado altera snapshot", () => {

    const data = fixture();

    const before =
        createVerificationSnapshot(data);

    data.certificate.status = "disabled";

    const after =
        createVerificationSnapshot(data);

    assert.notEqual(

        before.certificateRevision,

        after.certificateRevision
    );
});

test("Certificado de outra unidade rejeitado", () => {

    const data = fixture();

    data.certificate.store = OWNER;

    assert.throws(

        () => createVerificationSnapshot(data),

        { code: "FISCAL_SNAPSHOT_STORE_MISMATCH" }
    );
});

test("Auditoria antiga nao corresponde ao novo certificado", () => {

    const data = fixture();

    const before =
        createVerificationSnapshot(data);

    const audit = {

        store: STORE,

        kind: "automatic",

        issuerRevision:
            before.issuerRevision,

        certificateRevision:
            before.certificateRevision
    };

    assert.equal(

        matchesVerificationSnapshot(
            audit,
            before
        ),

        true
    );

    data.certificate.__v++;

    assert.equal(

        matchesVerificationSnapshot(

            audit,

            createVerificationSnapshot(data)
        ),

        false
    );
});

test("Troca do certificado preserva conferencia cadastral", () => {

    const data = fixture();

    const before =
        createVerificationSnapshot(data);

    const audit = {

        store: STORE,

        kind: "registration_cisc",

        issuerRevision:
            before.issuerRevision
    };

    data.certificate.__v++;

    assert.equal(

        matchesVerificationSnapshot(

            audit,

            createVerificationSnapshot(data)
        ),

        true
    );
});

// =====================================
// VALIDACOES DO MODELO
// =====================================

test("Auditoria automatica valida", async () => {

    const audit =
        newAuditFixture(
            automaticData()
        );

    await audit.validate();
});

test("Aprovacao sem titularidade rejeitada", async () => {

    const data = automaticData();

    data.ownershipVerified = false;

    const audit =
        newAuditFixture(data);

    await assert.rejects(

        audit.validate(),

        { name: "ValidationError" }
    );
});

test("Aprovacao sem SEFAZ operacional rejeitada", async () => {

    const data = automaticData();

    data.serviceCode = 108;

    const audit =
        newAuditFixture(data);

    await assert.rejects(

        audit.validate(),

        { name: "ValidationError" }
    );
});

test("Consulta automatica de producao rejeitada", async () => {

    const data = automaticData();

    data.environment = "production";

    const audit =
        newAuditFixture(data);

    await assert.rejects(

        audit.validate(),

        { name: "ValidationError" }
    );
});

test("Titularidade divergente pode ser auditada", async () => {

    const data = automaticData();

    data.outcome = "ownership_mismatch";

    data.ownershipVerified = false;

    data.serviceCode = null;

    await newAuditFixture(
        data
    ).validate();
});

test("Indisponibilidade da SEFAZ pode ser auditada", async () => {

    const data = automaticData();

    data.outcome = "service_unavailable";

    data.serviceCode = 108;

    await newAuditFixture(
        data
    ).validate();
});

test("Falha de execucao pode ser auditada", async () => {

    const data = automaticData();

    data.outcome = "error";

    data.ownershipVerified = null;

    data.serviceCode = null;

    data.failureCode = "execution_failed";

    await newAuditFixture(
        data
    ).validate();
});

test("Conferencia manual do CISC valida", async () => {

    await newAuditFixture(

        manualData()

    ).validate();
});

test("Conferencia manual sem responsavel rejeitada", async () => {

    const data = manualData();

    delete data.performedBy;

    await assert.rejects(

        newAuditFixture(
            data
        ).validate(),

        { name: "ValidationError" }
    );
});

test("Credenciamento de homologacao separado", async () => {

    const data = manualData();

    data.kind = "credential_homologation_ccc";

    data.environment = "homologation";

    data.documentModel = 65;

    await newAuditFixture(
        data
    ).validate();
});

test("Credenciamento de producao separado", async () => {

    const data = manualData();

    data.kind = "credential_production_ccc";

    data.environment = "production";

    data.documentModel = 65;

    await newAuditFixture(
        data
    ).validate();
});

test("Ambiente de credenciamento divergente rejeitado", async () => {

    const data = manualData();

    data.kind = "credential_production_ccc";

    data.environment = "homologation";

    data.documentModel = 65;

    await assert.rejects(

        newAuditFixture(
            data
        ).validate(),

        { name: "ValidationError" }
    );
});

test("Evidencia com data futura rejeitada", async () => {

    const data = manualData();

    data.evidenceAt =
        new Date(Date.now() + 86400000);

    await assert.rejects(

        newAuditFixture(
            data
        ).validate(),

        { name: "ValidationError" }
    );
});

test("Senha nao aceita no modelo", () => {

    assert.throws(

        () => newAuditFixture({

            ...automaticData(),

            password: "SECRET"
        }),

        { name: "StrictModeError" }
    );
});

test("Conteudo PFX nao aceito no modelo", () => {

    assert.throws(

        () => newAuditFixture({

            ...automaticData(),

            pfx: "SECRET"
        }),

        { name: "StrictModeError" }
    );
});

test("Auditoria sem habilitacao de emissao", () => {

    assert.throws(

        () => newAuditFixture({

            ...automaticData(),

            emissionEnabled: true
        }),

        { name: "StrictModeError" }
    );
});


// =====================================
// FIXTURE DE AUDITORIA DA POLITICA ATUAL
// =====================================

function newAuditFixture(data) {

    if (

        !data ||

        data.kind !== "automatic" ||

        data.outcome === "error" ||

        Object.hasOwn(
            data,
            "securityEvidence"
        )

    ) {

        return new FiscalVerificationAudit(
            data
        );
    }

    const {

        createSecurityEvidence

    } = require(
        "../services/fiscal/verificationSecurityEvidence"
    );

    const suppliedTime =
        new Date(
            data.createdAt ?? Date.now()
        ).getTime();

    const checkedAt = Number.isFinite(suppliedTime)

        ? Math.min(
            suppliedTime,
            Date.now()
        )

        : Date.now();

    const securityEvidence =
        createSecurityEvidence({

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

    return new FiscalVerificationAudit({

        ...data,

        securityEvidence
    });
}

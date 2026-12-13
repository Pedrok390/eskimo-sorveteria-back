"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {

    createFiscalVerificationControllers

} = require("../controllers/fiscalVerification");

const {

    createVerificationReadService

} = require(
    "../services/fiscal/verificationRead"
);

const STORE = "aaaaaaaaaaaaaaaaaaaaaaaa";

const OWNER = "bbbbbbbbbbbbbbbbbbbbbbbb";

const OTHER = "cccccccccccccccccccccccc";

// =====================================
// SIMULAR CONTROLLERS
// =====================================

function fixture() {

    const state = {

        calls: [],

        failure: null
    };

    async function capture(type, input) {

        state.calls.push({
            type,
            input
        });

        if (state.failure) {
            throw state.failure;
        }

        return {
            emissionEnabled: false
        };
    }

    const controllers =
        createFiscalVerificationControllers({

            auditService: {

                runAutomatic(input) {
                    return capture("automatic", input);
                },

                recordManual(input) {
                    return capture("manual", input);
                }
            },

            readService: {

                getStatus(input) {
                    return capture("status", input);
                },

                getHistory(input) {
                    return capture("history", input);
                }
            }
        });

    const req = {

        currentUser: {

            _id: OWNER,

            role: "owner",

            active: true
        },

        store: {

            _id: STORE,

            active: true,

            owners: [OWNER]
        },

        body: {}
    };

    const res = {

        headers: {},

        statusCode: null,

        data: null,

        set(key, value) {

            this.headers[key] = value;

            return this;
        },

        status(code) {

            this.statusCode = code;

            return this;
        },

        json(data) {

            this.data = data;

            return this;
        }
    };

    return {

        state,
        controllers,
        req,
        res
    };
}

test("Proprietario consulta situacao fiscal", async () => {

    const f = fixture();

    await f.controllers.getStatus(f.req, f.res);

    assert.equal(f.res.statusCode, 200);

    assert.equal(
        f.state.calls[0].input,
        STORE
    );

    assert.equal(
        f.res.headers["Cache-Control"],
        "no-store"
    );
});

test("Funcionario bloqueado", async () => {

    const f = fixture();

    f.req.currentUser.role = "employee";

    await f.controllers.getStatus(f.req, f.res);

    assert.equal(f.res.statusCode, 403);

    assert.equal(f.state.calls.length, 0);
});

test("Proprietario de outra loja bloqueado", async () => {

    const f = fixture();

    f.req.store.owners = [OTHER];

    await f.controllers.getHistory(f.req, f.res);

    assert.equal(f.res.statusCode, 403);

    assert.equal(f.state.calls.length, 0);
});

test("Usuario inativo bloqueado", async () => {

    const f = fixture();

    f.req.currentUser.active = false;

    await f.controllers.runAutomatic(f.req, f.res);

    assert.equal(f.res.statusCode, 403);
    assert.equal(f.state.calls.length, 0);
});

test("Loja inativa bloqueada", async () => {

    const f = fixture();

    f.req.store.active = false;

    await f.controllers.getStatus(f.req, f.res);

    assert.equal(f.res.statusCode, 403);
    assert.equal(f.state.calls.length, 0);
});

test("Verificacao automatica usa contexto autenticado", async () => {

    const f = fixture();

    await f.controllers.runAutomatic(f.req, f.res);

    assert.equal(f.res.statusCode, 201);

    assert.deepEqual(

        f.state.calls[0].input,

        {
            actorId: OWNER,
            storeId: STORE
        }
    );
});

test("Resultado automatico fornecido pelo cliente rejeitado", async () => {

    const f = fixture();

    f.req.body = {
        outcome: "passed"
    };

    await f.controllers.runAutomatic(f.req, f.res);

    assert.equal(f.res.statusCode, 400);

    assert.equal(f.state.calls.length, 0);
});

test("Conferencia manual usa responsavel autenticado", async () => {

    const f = fixture();

    f.req.body = {

        kind: "registration_cisc",

        outcome: "confirmed",

        evidenceAt: new Date().toISOString(),

        expectedIssuerRevision: "a".repeat(64)
    };

    await f.controllers.recordManual(f.req, f.res);

    assert.equal(f.res.statusCode, 201);

    assert.equal(
        f.state.calls[0].input.actorId,
        OWNER
    );

    assert.equal(
        f.state.calls[0].input.storeId,
        STORE
    );
});

test("Responsavel informado pelo cliente rejeitado", async () => {

    const f = fixture();

    f.req.body = {
        actorId: OTHER
    };

    await f.controllers.recordManual(f.req, f.res);

    assert.equal(f.res.statusCode, 400);

    assert.equal(f.state.calls.length, 0);
});

test("Concorrencia retorna HTTP 409", async () => {

    const f = fixture();

    f.state.failure = {
        code: "FISCAL_AUDIT_BUSY"
    };

    await f.controllers.runAutomatic(f.req, f.res);

    assert.equal(f.res.statusCode, 409);
});

test("Erro interno nao expoe detalhes", async () => {

    const f = fixture();

    f.state.failure = new Error("SECRET_INTERNAL");

    await f.controllers.getStatus(f.req, f.res);

    assert.equal(f.res.statusCode, 503);

    assert.ok(
        !JSON.stringify(f.res.data)
            .includes("SECRET_INTERNAL")
    );
});

// =====================================
// SIMULAR HISTORICO FISCAL
// =====================================

function readFixture() {

    const snapshot = {

        storeId: STORE,

        issuerRevision: "a".repeat(64),

        certificateRevision: "b".repeat(64)
    };

    const automatic = {

        _id: OTHER,

        store: STORE,

        performedBy: OWNER,

        kind: "automatic",

        outcome: "passed",

        environment: "homologation",

        documentModel: 65,

        ownershipVerified: true,

        serviceCode: 107,

        issuerRevision:
            snapshot.issuerRevision,

        certificateRevision:
            snapshot.certificateRevision,

        createdAt: new Date(),

        encrypted: "SECRET"
    };

    const state = {

        snapshot,

        records: [automatic],

        noIssuer: false,

        noCertificate: false,

        allowed: true
    };

    const service =
        createVerificationReadService({

            guard() {

                if (!state.allowed) {

                    throw new Error("BLOCKED");
                }
            },

            async snapshotReader(storeId, includeCertificate) {

                assert.equal(storeId, STORE);

                if (state.noIssuer) {

                    throw Object.assign(
                        new Error(),
                        { code: "FISCAL_ISSUER_NOT_FOUND" }
                    );
                }

                if (
                    state.noCertificate &&
                    includeCertificate
                ) {

                    throw Object.assign(
                        new Error(),
                        { code: "FISCAL_CERTIFICATE_NOT_FOUND" }
                    );
                }

                return {

                    ...state.snapshot,

                    certificateRevision:
                        includeCertificate
                            ? state.snapshot.certificateRevision
                            : null
                };
            },

            async latestReader(storeId, kind) {

                assert.equal(storeId, STORE);

                return state.records.find(
                    record => record.kind === kind
                ) || null;
            },

            async historyReader(storeId, limit) {

                assert.equal(storeId, STORE);
                assert.equal(limit, 20);

                return state.records;
            }
        });

    return {
        state,
        service
    };
}

test("Verificacao atual identificada", async () => {

    const f = readFixture();

    const result =
        await f.service.getStatus(STORE);

    assert.equal(
        result.checks.automatic.status,
        "passed"
    );

    assert.equal(
        result.checks.automatic.matchesCurrentSnapshot,
        true
    );

    assert.equal(result.emissionEnabled, false);

    assert.equal(result.usableForEmission, false);
});

test("Verificacao antiga marcada como desatualizada", async () => {

    const f = readFixture();

    f.state.snapshot.certificateRevision =
        "f".repeat(64);

    const result =
        await f.service.getStatus(STORE);

    assert.equal(
        result.checks.automatic.status,
        "outdated"
    );

    assert.equal(
        result.checks.automatic.matchesCurrentSnapshot,
        false
    );
});

test("Conferencias manuais ausentes ficam pendentes", async () => {

    const f = readFixture();

    const result =
        await f.service.getStatus(STORE);

    assert.equal(
        result.checks.registration_cisc.status,
        "pending"
    );

    assert.equal(
        result.checks.credential_homologation_ccc.status,
        "pending"
    );

    assert.equal(
        result.checks.credential_production_ccc.status,
        "pending"
    );
});

test("Cadastro sem certificado permite consulta", async () => {

    const f = readFixture();

    f.state.noCertificate = true;

    const result =
        await f.service.getStatus(STORE);

    assert.equal(result.issuerConfigured, true);

    assert.equal(
        result.certificateConfigured,
        false
    );

    assert.equal(
        result.checks.automatic.status,
        "outdated"
    );
});

test("Cadastro fiscal ausente permite consulta", async () => {

    const f = readFixture();

    f.state.noIssuer = true;

    const result =
        await f.service.getStatus(STORE);

    assert.equal(result.issuerConfigured, false);

    assert.equal(result.issuerRevision, null);

    assert.equal(result.emissionEnabled, false);
});

test("Historico limitado a vinte registros", async () => {

    const f = readFixture();

    f.state.records = Array.from(

        { length: 25 },

        () => ({ ...f.state.records[0] })
    );

    const result =
        await f.service.getHistory(STORE);

    assert.equal(result.history.length, 20);
});

test("Historico nao expoe material criptografico", async () => {

    const f = readFixture();

    const result =
        await f.service.getHistory(STORE);

    assert.equal(
        result.history[0].encrypted,
        undefined
    );

    assert.ok(
        !JSON.stringify(result).includes("SECRET")
    );
});

test("Consulta bloqueada em ambiente proibido", async () => {

    const f = readFixture();

    f.state.allowed = false;

    await assert.rejects(
        f.service.getStatus(STORE)
    );
});

"use strict";

const test = require("node:test");

const assert = require("node:assert/strict");

const {
    createCertificateAccess
} = require(
    "../services/fiscal/certificateAccess"
);

// =====================================
// DADOS FICTICIOS
// =====================================

const STORE_ID = "aaaaaaaaaaaaaaaaaaaaaaaa";

const OTHER_STORE = "bbbbbbbbbbbbbbbbbbbbbbbb";

const CNPJ = "11222333000181";

// =====================================
// SIMULAR DEPENDENCIAS
// =====================================

function fixture() {

    const now = Date.now();

    const metadata = {

        fingerprint256: "FICTITIOUS-FINGERPRINT",

        serialNumber: "AABB1234",

        validFrom:
            new Date(now - 86400000),

        validTo:
            new Date(now + 86400000)
    };

    const state = {

        env: {

            NODE_ENV: "development",

            FISCAL_CERTIFICATE_TEST_ENABLED: "true",

            MONGODB_URI: "mongodb://127.0.0.1:27017/eskimo_approval_test",
            APPROVAL_DATABASE: "eskimo_approval_test"
        },

        connection: {

            readyState: 1,

            name: "eskimo_approval_test",

            host: "127.0.0.1"
        },

        issuer: {

            store: STORE_ID,

            cnpj: CNPJ,

            address: {
                state: "RJ"
            }
        },

        record: {

            store: STORE_ID,

            environment: "homologation",

            certificateType: "A1",

            status: "pending_verification",

            metadata: {
                ...metadata
            },

            encrypted: {

                version: 1,

                algorithm: "aes-256-gcm",

                iv: Buffer.alloc(12),

                authTag: Buffer.alloc(16),

                ciphertext: Buffer.alloc(32)
            }
        },

        metadata,

        pfx: Buffer.from(
            "CERTIFICADO FICTICIO"
        ),

        queries: [],

        decryptCalls: 0,

        inspectionCalls: 0,

        decryptFails: false,

        inspectionFails: false,

        lookupFails: false
    };

    const access = createCertificateAccess({

        connection: state.connection,

        env: state.env,

        FiscalSettings: {

            findOne(query) {

                state.queries.push(query);

                return {

                    async select() {

                        if (state.lookupFails) {
                            throw new Error("SECRET");
                        }

                        return state.issuer;
                    }
                };
            }
        },

        FiscalCertificate: {

            findOne(query) {

                state.queries.push(query);

                return {

                    async select() {
                        return state.record;
                    }
                };
            }
        },

        decryptCertificate(input) {

            state.decryptCalls++;

            assert.equal(
                input.storeId,
                STORE_ID
            );

            if (state.decryptFails) {
                throw new Error("SECRET");
            }

            return {

                pfx: state.pfx,

                password: "SENHA FICTICIA"
            };
        },

        inspectCertificate() {

            state.inspectionCalls++;

            if (state.inspectionFails) {
                throw new Error("SECRET");
            }

            return state.metadata;
        }
    });

    return {
        state,
        access
    };
}

// =====================================
// TESTES DE RECUPERACAO
// =====================================

test("Acesso seguro ao certificado", async () => {

    const { state, access } = fixture();

    let temporaryAccess;

    const result = await access(
        STORE_ID,
        async material => {

            temporaryAccess = material;

            assert.equal(
                material.storeId,
                STORE_ID
            );

            assert.equal(
                material.issuerCnpj,
                CNPJ
            );

            assert.equal(
                material.pfx,
                state.pfx
            );

            assert.equal(
                material.password,
                "SENHA FICTICIA"
            );

            return {
                available: true
            };
        }
    );

    assert.deepEqual(
        result,
        { available: true }
    );

    assert.equal(
        temporaryAccess.pfx,
        null
    );

    assert.equal(
        temporaryAccess.password,
        null
    );

    assert.ok(
        state.pfx.every(value => value === 0)
    );
});

test("Consultas vinculadas a unidade", async () => {

    const { state, access } = fixture();

    await access(
        STORE_ID,
        async () => true
    );

    assert.deepEqual(

        state.queries,

        [
            {
                store: STORE_ID
            },
            {
                store: STORE_ID,
                environment: "homologation",
                certificateType: "A1"
            }
        ]
    );
});

test("Identificador de unidade invalido", async () => {

    const { state, access } = fixture();

    await assert.rejects(

        access("invalid", async () => true),

        { code: "FISCAL_STORE_INVALID" }
    );

    assert.equal(state.queries.length, 0);
});

test("Producao bloqueada antes da consulta", async () => {

    const { state, access } = fixture();

    state.env.NODE_ENV = "production";

    await assert.rejects(

        access(STORE_ID, async () => true),

        {
            code:
                "FISCAL_APPROVAL_ENVIRONMENT_REQUIRED"
        }
    );

    assert.equal(state.queries.length, 0);
});

test("Banco diferente bloqueado", async () => {

    const { state, access } = fixture();

    state.connection.name = "production";

    await assert.rejects(

        access(STORE_ID, async () => true),

        {
            code:
                "FISCAL_APPROVAL_ENVIRONMENT_REQUIRED"
        }
    );

    assert.equal(state.queries.length, 0);
});

test("Banco remoto bloqueado", async () => {

    const { state, access } = fixture();

    state.connection.host = "remote.example";

    await assert.rejects(

        access(STORE_ID, async () => true),

        {
            code:
                "FISCAL_APPROVAL_ENVIRONMENT_REQUIRED"
        }
    );

    assert.equal(state.queries.length, 0);
});

test("Flag fiscal obrigatoria", async () => {

    const { state, access } = fixture();

    state.env.FISCAL_CERTIFICATE_TEST_ENABLED =
        "false";

    await assert.rejects(

        access(STORE_ID, async () => true),

        {
            code:
                "FISCAL_APPROVAL_ENVIRONMENT_REQUIRED"
        }
    );

    assert.equal(state.queries.length, 0);
});

test("Certificado inexistente", async () => {

    const { state, access } = fixture();

    state.record = null;

    await assert.rejects(

        access(STORE_ID, async () => true),

        { code: "FISCAL_CERTIFICATE_NOT_FOUND" }
    );

    assert.equal(state.decryptCalls, 0);
});

test("Emitente inexistente", async () => {

    const { state, access } = fixture();

    state.issuer = null;

    await assert.rejects(

        access(STORE_ID, async () => true),

        { code: "FISCAL_ISSUER_NOT_FOUND" }
    );

    assert.equal(state.decryptCalls, 0);
});

test("Certificado de outra unidade bloqueado", async () => {

    const { state, access } = fixture();

    state.record.store = OTHER_STORE;

    await assert.rejects(

        access(STORE_ID, async () => true),

        {
            code:
                "FISCAL_CERTIFICATE_STORE_MISMATCH"
        }
    );

    assert.equal(state.decryptCalls, 0);
});

test("Emitente de outra unidade bloqueado", async () => {

    const { state, access } = fixture();

    state.issuer.store = OTHER_STORE;

    await assert.rejects(

        access(STORE_ID, async () => true),

        { code: "FISCAL_ISSUER_STORE_MISMATCH" }
    );

    assert.equal(state.decryptCalls, 0);
});

test("Certificado revogado bloqueado", async () => {

    const { state, access } = fixture();

    state.record.status = "revoked";

    await assert.rejects(

        access(STORE_ID, async () => true),

        { code: "FISCAL_CERTIFICATE_BLOCKED" }
    );

    assert.equal(state.decryptCalls, 0);
});

test("Certificado desabilitado bloqueado", async () => {

    const { state, access } = fixture();

    state.record.status = "disabled";

    await assert.rejects(

        access(STORE_ID, async () => true),

        { code: "FISCAL_CERTIFICATE_BLOCKED" }
    );

    assert.equal(state.decryptCalls, 0);
});

test("Certificado vencido bloqueado", async () => {

    const { state, access } = fixture();

    state.record.metadata.validTo =
        new Date(Date.now() - 1000);

    await assert.rejects(

        access(STORE_ID, async () => true),

        {
            code:
                "FISCAL_CERTIFICATE_OUTSIDE_VALIDITY"
        }
    );

    assert.equal(state.decryptCalls, 0);
});

test("CNPJ fiscal invalido bloqueado", async () => {

    const { state, access } = fixture();

    state.issuer.cnpj = "00000000000000";

    await assert.rejects(

        access(STORE_ID, async () => true),

        { code: "FISCAL_ISSUER_CNPJ_INVALID" }
    );

    assert.equal(state.decryptCalls, 0);
});

test("Erro de descriptografia protegido", async () => {

    const { state, access } = fixture();

    state.decryptFails = true;

    await assert.rejects(

        access(STORE_ID, async () => true),

        {
            code:
                "FISCAL_CERTIFICATE_DECRYPTION_FAILED"
        }
    );

    assert.equal(state.inspectionCalls, 0);
});

test("Integridade divergente bloqueada", async () => {

    const { state, access } = fixture();

    state.metadata.fingerprint256 = "DIFFERENT";

    let executed = false;

    await assert.rejects(

        access(STORE_ID, async () => {

            executed = true;
        }),

        {
            code:
                "FISCAL_CERTIFICATE_INTEGRITY_FAILED"
        }
    );

    assert.equal(executed, false);

    assert.ok(
        state.pfx.every(value => value === 0)
    );
});

test("Numero de serie divergente bloqueado", async () => {

    const { state, access } = fixture();

    state.metadata.serialNumber = "FFFF1234";

    await assert.rejects(

        access(STORE_ID, async () => true),

        {
            code:
                "FISCAL_CERTIFICATE_INTEGRITY_FAILED"
        }
    );

    assert.ok(
        state.pfx.every(value => value === 0)
    );
});

test("Falha de inspecao limpa certificado", async () => {

    const { state, access } = fixture();

    state.inspectionFails = true;

    await assert.rejects(

        access(STORE_ID, async () => true),

        {
            code:
                "FISCAL_CERTIFICATE_INSPECTION_FAILED"
        }
    );

    assert.ok(
        state.pfx.every(value => value === 0)
    );
});

test("Falha da operacao limpa material sensivel", async () => {

    const { state, access } = fixture();

    let temporaryAccess;

    await assert.rejects(

        access(STORE_ID, async material => {

            temporaryAccess = material;

            throw new Error("SECRET");
        }),

        {
            code:
                "FISCAL_CERTIFICATE_OPERATION_FAILED"
        }
    );

    assert.equal(
        temporaryAccess.password,
        null
    );

    assert.equal(
        temporaryAccess.pfx,
        null
    );

    assert.ok(
        state.pfx.every(value => value === 0)
    );
});

test("Falha no banco nao expoe detalhes", async () => {

    const { state, access } = fixture();

    state.lookupFails = true;

    await assert.rejects(

        access(STORE_ID, async () => true),

        {
            code:
                "FISCAL_CERTIFICATE_LOOKUP_FAILED"
        }
    );

    assert.equal(state.decryptCalls, 0);
});

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
    validateSigningInput,
    inspectSignedDocument
} = require("../services/fiscal/nfceSigningWorker");

const {
    validateReadiness,
    validateSigningResponse,
    createOfflineSigning
} = require("../services/fiscal/nfceSigning");

const FINGERPRINT =
    Array(32).fill("AA").join(":");

const STORE =
    "111111111111111111111111";

const PRODUCT =
    "222222222222222222222222";

const KEY =
    "33261211222333000181" +
    "650010000000011123456780";

function snapshot() {

    return {

        issuerRevision: "issuer-test",

        certificateRevision: "certificate-test"
    };
}

function readiness() {

    return {

        environment: "homologation",

        documentModel: 65,

        emissionEnabled: false,

        ...snapshot(),

        checks: {

            automatic: {

                status: "passed",

                matchesCurrentSnapshot: true,

                validity: {

                    current: true
                }
            },

            registration_cisc: {

                status: "confirmed",

                matchesCurrentSnapshot: true,

                validity: {

                    current: true
                }
            }
        }
    };
}

function draft() {

    return {

        environment: "homologation",

        documentModel: 65,

        accessKey: KEY,

        totalCents: 250,

        signed: false,

        schemaValidated: false,

        authorized: false,

        emissionEnabled: false,

        xml:

            '<NFe><infNFe Id="NFe' +

            KEY +

            '"><emit><CNPJ>11222333000181</CNPJ></emit>' +

            '<ide><tpAmb>2</tpAmb><mod>65</mod></ide>' +

            '</infNFe></NFe>'
    };
}

function workerInput() {

    return {

        pfx:
            Buffer.from("synthetic-test")
                .toString("base64"),

        password: "synthetic-password",

        serialNumber: "AABBCC",

        issuerCnpj: "11222333000181",

        fingerprint256: FINGERPRINT,

        draft: draft()
    };
}

function response() {

    return {

        ok: true,

        data: {

            environment: "homologation",

            documentModel: 65,

            accessKey: KEY,

            totalCents: 250,

            fingerprint256: FINGERPRINT,

            xmlHash: "a".repeat(64),

            xmlBytes: 4500,

            ownershipVerified: true,

            certificateMatched: true,

            signed: true,

            schemaValidated: true,

            authorized: false,

            transmitted: false,

            emissionEnabled: false
        }
    };
}

test("Entrada interna valida aceita", () => {

    assert.equal(

        validateSigningInput(workerInput()),

        true
    );
});

test("CNPJ divergente da chave rejeitado", () => {

    const input = workerInput();

    input.draft.accessKey =
        "0".repeat(44);

    assert.throws(

        () => validateSigningInput(input),

        { code: "NFCE_SIGNING_DRAFT_INVALID" }
    );
});

test("Documento de producao rejeitado", () => {

    const input = workerInput();

    input.draft.environment = "production";

    assert.throws(

        () => validateSigningInput(input),

        { code: "NFCE_SIGNING_DRAFT_INVALID" }
    );
});

test("Campos IPC adicionais rejeitados", () => {

    const input = workerInput();

    input.transmit = true;

    assert.throws(

        () => validateSigningInput(input),

        { code: "NFCE_SIGNING_INPUT_INVALID" }
    );
});

test("Fingerprint invalido rejeitado", () => {

    const input = workerInput();

    input.fingerprint256 = "invalid";

    assert.throws(

        () => validateSigningInput(input),

        { code: "NFCE_SIGNING_DRAFT_INVALID" }
    );
});

test("XML sem assinatura rejeitado", () => {

    assert.throws(

        () => inspectSignedDocument(

            draft().xml,

            workerInput()
        ),

        { code: "NFCE_SIGNED_DOCUMENT_INVALID" }
    );
});

test("Verificacoes vigentes permitem preparacao offline", () => {

    assert.equal(

        validateReadiness(

            readiness(),

            snapshot()
        ),

        true
    );
});

test("Verificacao automatica vencida impede assinatura", () => {

    const status = readiness();

    status.checks.automatic.validity.current =
        false;

    assert.throws(

        () => validateReadiness(status, snapshot()),

        { code: "NFCE_SIGNING_VERIFICATION_REQUIRED" }
    );
});

test("Conferencia cadastral pendente impede assinatura", () => {

    const status = readiness();

    status.checks.registration_cisc.status =
        "pending";

    assert.throws(

        () => validateReadiness(status, snapshot()),

        { code: "NFCE_SIGNING_REGISTRATION_REQUIRED" }
    );
});

test("Snapshot divergente impede assinatura", () => {

    const status = readiness();

    status.issuerRevision = "changed";

    assert.throws(

        () => validateReadiness(status, snapshot()),

        { code: "NFCE_SIGNING_SNAPSHOT_INVALID" }
    );
});

test("Resposta de assinatura aceita sem autorizar emissao", () => {

    const result = validateSigningResponse(

        response(),

        draft(),

        FINGERPRINT
    );

    assert.equal(result.signed, true);

    assert.equal(result.authorized, false);

    assert.equal(result.transmitted, false);

    assert.equal(result.numberReserved, false);

    assert.equal(result.emissionEnabled, false);
});

test("Chave divergente rejeitada na resposta", () => {

    const value = response();

    value.data.accessKey =
        "0".repeat(44);

    assert.throws(

        () => validateSigningResponse(

            value,

            draft(),

            FINGERPRINT
        ),

        { code: "NFCE_SIGNING_RESPONSE_INVALID" }
    );
});

test("Valor divergente rejeitado na resposta", () => {

    const value = response();

    value.data.totalCents = 251;

    assert.throws(

        () => validateSigningResponse(

            value,

            draft(),

            FINGERPRINT
        ),

        { code: "NFCE_SIGNING_RESPONSE_INVALID" }
    );
});

test("Certificado divergente rejeitado na resposta", () => {

    const value = response();

    value.data.fingerprint256 = "different";

    assert.throws(

        () => validateSigningResponse(

            value,

            draft(),

            FINGERPRINT
        ),

        { code: "NFCE_SIGNING_RESPONSE_INVALID" }
    );
});

test("Transmissao inesperada rejeitada", () => {

    const value = response();

    value.data.transmitted = true;

    assert.throws(

        () => validateSigningResponse(

            value,

            draft(),

            FINGERPRINT
        ),

        { code: "NFCE_SIGNING_RESPONSE_INVALID" }
    );
});

test("Ambiente proibido bloqueado antes da leitura", async () => {

    let reads = 0;

    const sign = createOfflineSigning({

        environmentGuard() {

            throw Object.assign(

                new Error("blocked"),

                { code: "ENVIRONMENT_BLOCKED" }
            );
        },

        async contextReader() {

            reads++;
        },

        protectedCertificateAccess() {},

        workerRunner() {}
    });

    await assert.rejects(

        sign({

            storeId: STORE,

            storeProductId: PRODUCT,

            environment: "homologation",

            offlineTest: true
        }),

        { code: "ENVIRONMENT_BLOCKED" }
    );

    assert.equal(reads, 0);
});

test("Cadastro ausente impede acesso ao certificado", async () => {

    let certificateCalls = 0;

    const sign = createOfflineSigning({

        environmentGuard() {},

        async contextReader() {

            throw Object.assign(

                new Error("missing"),

                { code: "NFCE_SIGNING_DATA_MISSING" }
            );
        },

        protectedCertificateAccess() {

            certificateCalls++;
        },

        workerRunner() {}
    });

    await assert.rejects(

        sign({

            storeId: STORE,

            storeProductId: PRODUCT,

            environment: "homologation",

            offlineTest: true
        }),

        { code: "NFCE_SIGNING_DATA_MISSING" }
    );

    assert.equal(certificateCalls, 0);
});

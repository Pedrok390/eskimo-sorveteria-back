"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");

require("dotenv").config({ quiet: true });

const mongoose = require("mongoose");
const express = require("express");
const jwt = require("jsonwebtoken");

const {
    validateStartup,
    isApprovalEnvironment
} = require("../config/environment");

// =====================================
// PROTEGER AMBIENTE DE TESTES
// =====================================

function guard() {

    assert.equal(
        process.env.APPROVAL_DATABASE,
        "eskimo_approval_test"
    );

    assert.equal(
        isApprovalEnvironment(
            mongoose.connection,
            "FISCAL_CERTIFICATE_TEST_ENABLED"
        ),
        true
    );
}

function validateEnvironment() {

    assert.notEqual(
        process.env.NODE_ENV,
        "production"
    );

    assert.equal(
        process.env.APPROVAL_DATABASE,
        "eskimo_approval_test"
    );

    assert.equal(
        process.env.FISCAL_CERTIFICATE_TEST_ENABLED,
        "true"
    );

    validateStartup(
        process.env,
        mongoose.mongo.MongoClient
    );
}

// =====================================
// MODELOS
// =====================================

mongoose.set("autoIndex", false);
mongoose.set("autoCreate", false);

const User = require("../models/users");
const Store = require("../models/stores");

const FiscalSettings = require(
    "../models/fiscalSettings"
);

const FiscalCertificate = require(
    "../models/fiscalCertificates"
);

const FiscalVerificationAudit = require(
    "../models/fiscalVerificationAudits"
);

// =====================================
// IDENTIFICADORES EXCLUSIVOS DOS TESTES
// =====================================

const fixture = {

    storeId: new mongoose.Types.ObjectId(),

    ownerId: new mongoose.Types.ObjectId(),

    employeeId: new mongoose.Types.ObjectId(),

    inactiveId: new mongoose.Types.ObjectId(),

    issuerId: new mongoose.Types.ObjectId(),

    suffix: crypto.randomBytes(8).toString("hex")
};

let server = null;
let baseUrl = null;
let passed = 0;

// =====================================
// GERAR TOKEN LOCAL
// =====================================

function tokenFor(userId, role, type) {

    return jwt.sign(

        {
            _id: String(userId),
            role,
            ...(type ? { type } : {})
        },

        process.env.JWT_SECRET,

        {
            expiresIn: "10m"
        }
    );
}

// =====================================
// EXECUTAR REQUISICAO HTTP
// =====================================

async function request({

    method = "GET",

    storeId,

    endpoint = "",

    token,

    body

}) {

    const headers = {
        Accept: "application/json"
    };

    if (token) {
        headers.Authorization = "Bearer " + token;
    }

    if (body !== undefined) {
        headers["Content-Type"] = "application/json";
    }

    const response = await fetch(

        baseUrl +
        "/stores/" +
        storeId +
        "/fiscal-verification" +
        endpoint,

        {
            method,
            headers,

            body: body === undefined
                ? undefined
                : JSON.stringify(body),

            signal: AbortSignal.timeout(60000)
        }
    );

    const text = await response.text();

    let data = null;

    try {
        data = JSON.parse(text);
    } catch {}

    return {

        status: response.status,

        cacheControl:
            response.headers.get("cache-control"),

        data
    };
}

// =====================================
// VALIDAR RESPOSTA
// =====================================

async function expect(label, expected, options) {

    const result = await request(options);

    assert.equal(

        result.status,

        expected,

        label +
        ": HTTP esperado " +
        expected +
        ", recebido " +
        result.status
    );

    passed++;

    console.log(
        "[OK]",
        label,
        "- HTTP",
        expected
    );

    return result.data;
}

// =====================================
// CRIAR USUARIOS FICTICIOS
// =====================================

async function createUser(id, role, active) {

    guard();

    return User.create({

        _id: id,

        name: "FISCAL HTTP TEST",

        email:
            String(id) +
            "@fiscal-test.invalid",

        password:
            crypto.randomBytes(32)
                .toString("hex"),

        role,

        active,

        store:
            role === "employee"
                ? fixture.storeId
                : null
    });
}

// =====================================
// CRIAR UNIDADE FICTICIA
// =====================================

async function createFixtures() {

    guard();

    await createUser(
        fixture.ownerId,
        "owner",
        true
    );

    await createUser(
        fixture.employeeId,
        "employee",
        true
    );

    await createUser(
        fixture.inactiveId,
        "owner",
        false
    );

    await Store.create({

        _id: fixture.storeId,

        name: "FISCAL HTTP TEST",

        code:
            "FISCAL-TEST-" +
            fixture.suffix,

        owners: [
            fixture.ownerId,
            fixture.inactiveId
        ],

        active: true
    });

    await FiscalSettings.create({

        _id: fixture.issuerId,

        store: fixture.storeId,

        legalName: "EMPRESA FICTICIA LTDA",

        tradeName: "FISCAL HTTP TEST",

        cnpj: "11222333000181",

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
        },

        createdBy: fixture.ownerId,

        updatedBy: fixture.ownerId
    });

    console.log(
        "[OK] Registros ficticios criados"
    );
}

// =====================================
// LOCALIZAR UNIDADE REAL DE APROVACAO
// =====================================

async function findRealStore() {

    guard();

    const certificates =
        await FiscalCertificate.find({

            environment: "homologation",

            certificateType: "A1",

            status: {
                $in: [
                    "pending_verification",
                    "verified"
                ]
            }

        }).select(

            "store updatedBy status"

        ).limit(2).lean();

    assert.equal(certificates.length, 1);

    const certificate = certificates[0];

    const owner = await User.findOne({

        _id: certificate.updatedBy,

        role: "owner",

        active: true

    }).select("_id").lean();

    assert.ok(owner);

    const store = await Store.exists({

        _id: certificate.store,

        owners: owner._id,

        active: true
    });

    assert.ok(store);

    return {

        storeId: String(certificate.store),

        ownerId: String(owner._id)
    };
}

// =====================================
// INICIAR SERVIDOR HTTP ISOLADO
// =====================================

async function startServer() {

    const app = express();

    app.use(express.json());

    app.use(

        "/stores",

        require("../routes/stores")
    );

    app.use((error, req, res, next) => {

        res.status(500).json({
            message: "Erro interno controlado."
        });
    });

    await new Promise((resolve, reject) => {

        server = app.listen(
            0,
            "127.0.0.1",
            resolve
        );

        server.once("error", reject);
    });

    baseUrl =
        "http://127.0.0.1:" +
        server.address().port;

    console.log(
        "[OK] Servidor HTTP isolado iniciado"
    );
}

// =====================================
// EXECUTAR TESTES
// =====================================

async function runTests(real) {

    const storeId = String(fixture.storeId);

    const ownerToken = tokenFor(
        fixture.ownerId,
        "owner"
    );

    const employeeToken = tokenFor(
        fixture.employeeId,
        "employee"
    );

    const inactiveToken = tokenFor(
        fixture.inactiveId,
        "owner"
    );

    const realToken = tokenFor(
        real.ownerId,
        "owner"
    );

    const customerToken = tokenFor(
        fixture.ownerId,
        "owner",
        "customer"
    );

    // ---------------------------------
    // AUTENTICACAO E PERMISSOES
    // ---------------------------------

    await expect(
        "Sem autenticacao",
        401,
        { storeId }
    );

    await expect(
        "Token invalido",
        401,
        {
            storeId,
            token: "invalid"
        }
    );

    await expect(
        "Token de cliente bloqueado",
        403,
        {
            storeId,
            token: customerToken
        }
    );

    await expect(
        "Funcionario bloqueado",
        403,
        {
            storeId,
            token: employeeToken
        }
    );

    await expect(
        "Proprietario de outra unidade bloqueado",
        403,
        {
            storeId: real.storeId,
            token: ownerToken
        }
    );

    await expect(
        "Usuario inativo bloqueado",
        403,
        {
            storeId,
            token: inactiveToken
        }
    );

    // ---------------------------------
    // CONSULTAR UNIDADE FICTICIA
    // ---------------------------------

    const status = await expect(
        "Proprietario autorizado",
        200,
        {
            storeId,
            token: ownerToken
        }
    );

    assert.equal(
        status.verification.issuerConfigured,
        true
    );

    assert.equal(
        status.verification.certificateConfigured,
        false
    );

    assert.equal(
        status.verification.emissionEnabled,
        false
    );

    const revision =
        status.verification.issuerRevision;

    assert.match(
        revision,
        /^[a-f0-9]{64}$/
    );

    const emptyHistory = await expect(
        "Consulta do historico",
        200,
        {
            storeId,
            token: ownerToken,
            endpoint: "/history"
        }
    );

    assert.equal(
        emptyHistory.history.length,
        0
    );

    // ---------------------------------
    // IMPEDIR MANIPULACAO PELO CLIENTE
    // ---------------------------------

    await expect(
        "Resultado automatico forjado",
        400,
        {
            storeId,
            token: ownerToken,
            method: "POST",
            endpoint: "/automatic",
            body: {
                outcome: "passed"
            }
        }
    );

    await expect(
        "Responsavel forjado",
        400,
        {
            storeId,
            token: ownerToken,
            method: "POST",
            endpoint: "/manual",
            body: {
                actorId: real.ownerId
            }
        }
    );

    const manualBody = {

        kind: "registration_cisc",

        outcome: "confirmed",

        evidenceAt:
            new Date().toISOString(),

        expectedIssuerRevision:
            revision
    };

    await expect(
        "Snapshot desatualizado",
        409,
        {
            storeId,
            token: ownerToken,
            method: "POST",
            endpoint: "/manual",
            body: {
                ...manualBody,

                expectedIssuerRevision:
                    "f".repeat(64)
            }
        }
    );

    await expect(
        "Data futura bloqueada",
        400,
        {
            storeId,
            token: ownerToken,
            method: "POST",
            endpoint: "/manual",
            body: {
                ...manualBody,

                evidenceAt: new Date(
                    Date.now() + 86400000
                ).toISOString()
            }
        }
    );

    assert.equal(

        await FiscalVerificationAudit.countDocuments({
            store: fixture.storeId
        }),

        0
    );

    console.log(
        "[OK] Requisicoes invalidas nao geraram auditorias"
    );

    // ---------------------------------
    // CONFERENCIA MANUAL FICTICIA
    // ---------------------------------

    const manual = await expect(
        "Conferencia manual valida",
        201,
        {
            storeId,
            token: ownerToken,
            method: "POST",
            endpoint: "/manual",
            body: manualBody
        }
    );

    assert.equal(
        manual.audit.outcome,
        "confirmed"
    );

    assert.equal(
        manual.audit.performedBy,
        String(fixture.ownerId)
    );

    assert.equal(
        manual.audit.emissionEnabled,
        false
    );

    const updatedStatus = await expect(
        "Conferencia manual recuperada",
        200,
        {
            storeId,
            token: ownerToken
        }
    );

    assert.equal(

        updatedStatus.verification
            .checks.registration_cisc.status,

        "confirmed"
    );

    // ---------------------------------
    // VERIFICACAO AUTOMATICA REAL
    // ---------------------------------

    guard();

    const previousSnapshot = await FiscalCertificate.findOne({

        store: real.storeId,

        environment: "homologation"

    }).select("status updatedAt __v").lean();

    assert.ok(previousSnapshot);

    const automatic = await expect(
        "Verificacao automatica real",
        201,
        {
            storeId: real.storeId,
            token: realToken,
            method: "POST",
            endpoint: "/automatic",
            body: {}
        }
    );

    assert.equal(
        automatic.audit.outcome,
        "passed"
    );

    assert.equal(
        automatic.audit.serviceCode,
        107
    );

    assert.equal(
        automatic.audit.ownershipVerified,
        true
    );

    assert.equal(
        automatic.audit.emissionEnabled,
        false
    );

    const persisted =
        await FiscalVerificationAudit.exists({

            _id: automatic.audit.id,

            store: real.storeId,

            kind: "automatic",

            outcome: "passed",

            serviceCode: 107
        });

    assert.ok(persisted);

    const currentSnapshot = await FiscalCertificate.findOne({

        store: real.storeId,

        environment: "homologation"

    }).select("status updatedAt __v").lean();

    assert.deepEqual(
        currentSnapshot,
        previousSnapshot
    );

    console.log(
        "[OK] Auditoria real persistida"
    );

    console.log(
        "[OK] Certificado real preservado"
    );

    // ---------------------------------
    // PROTEGER AMBIENTES
    // ---------------------------------

    const previousFlag =
        process.env.FISCAL_CERTIFICATE_TEST_ENABLED;

    const previousEnvironment =
        process.env.NODE_ENV;

    try {

        process.env.FISCAL_CERTIFICATE_TEST_ENABLED =
            "false";

        await expect(
            "Funcionalidade fiscal desabilitada",
            503,
            {
                storeId,
                token: ownerToken
            }
        );

        process.env.FISCAL_CERTIFICATE_TEST_ENABLED =
            previousFlag;

        process.env.NODE_ENV = "production";

        await expect(
            "Ambiente de producao bloqueado",
            503,
            {
                storeId,
                token: ownerToken
            }
        );

    } finally {

        process.env.FISCAL_CERTIFICATE_TEST_ENABLED =
            previousFlag;

        if (previousEnvironment === undefined) {

            delete process.env.NODE_ENV;

        } else {

            process.env.NODE_ENV =
                previousEnvironment;
        }
    }

    // ---------------------------------
    // IMPEDIR EXCLUSAO DA AUDITORIA
    // ---------------------------------

    await expect(
        "Exclusao de auditoria indisponivel",
        404,
        {
            storeId,
            token: ownerToken,
            method: "DELETE",
            endpoint: "/history/" + manual.audit.id
        }
    );

    assert.ok(

        await FiscalVerificationAudit.exists({

            _id: manual.audit.id,

            store: fixture.storeId
        })
    );

    console.log(
        "[OK] Auditoria preservada"
    );

    // ---------------------------------
    // CACHE E DADOS CONFIDENCIAIS
    // ---------------------------------

    const finalResponse = await request({

        storeId: real.storeId,

        token: realToken
    });

    assert.equal(finalResponse.status, 200);

    assert.equal(
        finalResponse.cacheControl,
        "no-store"
    );

    assert.equal(

        finalResponse.data.verification
            .checks.automatic.status,

        "passed"
    );

    assert.equal(

        finalResponse.data.verification
            .usableForEmission,

        false
    );

    const serialized =
        JSON.stringify(finalResponse.data);

    for (const field of [

        "password",

        "pfx",

        "pfxBase64",

        "encrypted",

        "ciphertext"

    ]) {

        assert.ok(
            !serialized.includes('"' + field + '":')
        );
    }

    console.log("[OK] Cache desabilitado");
    console.log("[OK] Dados confidenciais ausentes");
    console.log("[OK] Emissao permanece bloqueada");

    assert.equal(passed, 18);
}

// =====================================
// REMOVER SOMENTE REGISTROS FICTICIOS
// =====================================

async function cleanupFixtures() {

    guard();

    await FiscalVerificationAudit.deleteMany({

        store: fixture.storeId
    });

    await FiscalSettings.deleteOne({

        _id: fixture.issuerId,

        store: fixture.storeId
    });

    await Store.deleteOne({

        _id: fixture.storeId,

        code:
            "FISCAL-TEST-" +
            fixture.suffix
    });

    await User.deleteMany({

        _id: {

            $in: [
                fixture.ownerId,
                fixture.employeeId,
                fixture.inactiveId
            ]
        }
    });

    console.log(
        "[OK] Registros ficticios removidos"
    );
}

// =====================================
// EXECUCAO PRINCIPAL
// =====================================

async function main() {

    validateEnvironment();

    await mongoose.connect(

        process.env.MONGODB_URI,

        {
            autoIndex: false,

            autoCreate: false,

            serverSelectionTimeoutMS: 5000
        }
    );

    guard();

    console.log(
        "[OK] Banco local de aprovacao validado"
    );

    const real = await findRealStore();

    await createFixtures();

    await startServer();

    await runTests(real);
}

(async () => {

    try {

        await main();

    } catch (error) {

        console.error(

            "FALHA:",

            error.code || error.name
        );

        if (error.name === "AssertionError") {

            // Exibir apenas mensagens de testes HTTP
            // previamente controladas.

            if (
                typeof error.message === "string" &&
                error.message.includes(": HTTP esperado ")
            ) {
                console.error(error.message);
            }
        }

        process.exitCode = 1;

    } finally {

        try {

            if (server) {

                await new Promise((resolve, reject) => {

                    server.close(error => {

                        if (error) {
                            reject(error);
                        } else {
                            resolve();
                        }
                    });
                });
            }

            if (

                isApprovalEnvironment(

                    mongoose.connection,

                    "FISCAL_CERTIFICATE_TEST_ENABLED"
                )

            ) {

                await cleanupFixtures();
            }

        } catch {

            console.error(
                "FALHA NA LIMPEZA DOS TESTES"
            );

            process.exitCode = 1;

        } finally {

            await mongoose.disconnect();
        }

        console.log(
            "\nCenarios HTTP aprovados:",
            passed + "/18"
        );

        console.log(
            "Nota fiscal solicitada: NAO"
        );

        if (!process.exitCode) {

            console.log(
                "\nETAPA 43.3D.4G APROVADA"
            );
        }
    }

})();
"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");

require("dotenv").config({ quiet: true });

const mongoose = require("mongoose");
const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

// =====================================
// PROTEGER AMBIENTE DE APROVACAO
// =====================================

const APPROVAL_DATABASE =
    "eskimo_approval_test";

const APPROVAL_URI =
    "mongodb://127.0.0.1:27017/eskimo_approval_test";

function validateEnvironment() {

    assert.ok(
        process.env.NODE_ENV === "development",
        "Teste permitido somente em desenvolvimento."
    );

    assert.ok(
        process.env.APPROVAL_DATABASE === APPROVAL_DATABASE,
        "Banco de aprovacao nao autorizado."
    );

    assert.ok(
        process.env.MONGODB_URI === APPROVAL_URI,
        "URI diferente do banco local de aprovacao."
    );

    assert.ok(
        process.env.NODE_TLS_REJECT_UNAUTHORIZED !== "0",
        "Configuracao TLS insegura."
    );
}

function guardDatabase() {

    assert.ok(
        mongoose.connection.readyState === 1,
        "MongoDB desconectado."
    );

    assert.ok(
        mongoose.connection.name === APPROVAL_DATABASE,
        "Banco conectado nao autorizado."
    );

    assert.ok(
        mongoose.connection.host === "127.0.0.1",
        "Servidor MongoDB nao autorizado."
    );
}

validateEnvironment();

console.log("[OK] Ambiente de aprovacao autorizado");

// =====================================
// CHAVES EXCLUSIVAS DOS TESTES
// =====================================
//
// Nao modificar o arquivo .env.
// Estas chaves existem apenas neste processo.

const testSecret =
    crypto.randomBytes(48).toString("hex");

process.env.JWT_SECRET = testSecret;

process.env.CUSTOMER_JWT_SECRET =
    testSecret;

process.env.CUSTOMER_LOGIN_CODE_SECRET =
    crypto.randomBytes(48).toString("hex");

process.env.CUSTOMER_PASSWORD_RESET_SECRET =
    crypto.randomBytes(48).toString("hex");

process.env.EMAIL_FROM =
    "approval@example.test";

mongoose.set("autoIndex", false);
mongoose.set("autoCreate", false);

// =====================================
// CLIENTES EXCLUSIVOS DOS TESTES
// =====================================

const suffix =
    crypto.randomBytes(8).toString("hex");

const fixture = {

    firstEmail:
        "auth-approval-" + suffix + "@example.test",

    secondEmail:
        "auth-approval-secondary-" +
        suffix +
        "@example.test",

    originalPassword:
        "Approval-" +
        crypto.randomBytes(12).toString("hex"),

    newPassword:
        "Changed-" +
        crypto.randomBytes(12).toString("hex")
};

const allowedEmails = new Set([
    fixture.firstEmail,
    fixture.secondEmail
]);

const messages = [];

let simulateEmailFailure = false;
let server = null;
let baseUrl = null;
let passed = 0;
let fixtureStarted = false;

// =====================================
// SIMULAR RESEND
// =====================================
//
// Apenas o envio externo sera simulado.
// Controllers e servicos permanecem reais.

const resendPath =
    require.resolve("../utils/resend");

assert.ok(
    !require.cache[resendPath],
    "Resend carregado antes da substituicao."
);

require.cache[resendPath] = {

    id: resendPath,

    filename: resendPath,

    loaded: true,

    exports: {

        emails: {

            async send(message) {

                assert.ok(
                    allowedEmails.has(message.to),
                    "Destinatario nao autorizado."
                );

                if (simulateEmailFailure) {

                    return {
                        error: {
                            message:
                                "Falha simulada de envio."
                        }
                    };
                }

                messages.push({

                    to: message.to,

                    subject: message.subject,

                    html: message.html
                });

                return {

                    data: {
                        id: crypto.randomUUID()
                    },

                    error: null
                };
            }
        }
    }
};

console.log("[OK] Resend isolado de chamadas externas");

// =====================================
// MODELOS E ROTAS REAIS
// =====================================

const Client =
    require("../models/clients");

const LoginCode =
    require("../models/loginCode");

const ResetCode =
    require("../models/customerPasswordResetCode");

const ResetGrant =
    require("../models/customerPasswordResetGrant");

const CustomerSession =
    require("../models/customerSession");

const clientsRouter =
    require("../routes/clients");

const employeeAuth =
    require("../middlewares/auth");

// =====================================
// FUNCOES DE VALIDACAO
// =====================================

function success(message) {

    passed++;

    console.log("[OK]", message);
}

function expectStatus(response, expected, label) {

    assert.ok(
        response.status === expected,
        label +
        ": esperado HTTP " +
        expected +
        ", recebido HTTP " +
        response.status
    );
}

function requireToken(response) {

    assert.ok(
        typeof response.data?.token === "string",
        "JWT nao recebido."
    );

    return response.data.token;
}

function assertNoToken(response) {

    assert.ok(
        !response.data?.token &&
        !response.data?.jwt,
        "Token emitido indevidamente."
    );
}

function latestEmail(email, purpose) {

    const matches = messages.filter(message => {

        if (message.to !== email) {

            return false;
        }

        const subject = String(
            message.subject
        ).toLowerCase();

        if (purpose === "reset") {

            return subject.includes(
                "recupera"
            );
        }

        if (purpose === "login") {

            return subject.includes(
                "acesso"
            );
        }

        return false;
    });

    assert.ok(
        matches.length > 0,
        "Mensagem de autenticacao nao encontrada."
    );

    const message = matches.at(-1);

    const code = message.html.match(
        />\s*(\d{6})\s*</
    )?.[1];

    assert.ok(
        typeof code === "string" &&
        /^\d{6}$/.test(code),
        "Codigo de seis digitos nao encontrado."
    );

    return code;
}

// =====================================
// REQUISICOES HTTP
// =====================================

async function request(
    endpoint,
    {
        method = "GET",
        token,
        body
    } = {}
) {

    const headers = {

        Accept: "application/json"
    };

    if (token) {

        headers.Authorization =
            "Bearer " + token;
    }

    if (body !== undefined) {

        headers["Content-Type"] =
            "application/json";
    }

    const response = await fetch(

        baseUrl + endpoint,

        {
            method,

            headers,

            body: body === undefined
                ? undefined
                : JSON.stringify(body),

            signal:
                AbortSignal.timeout(15000)
        }
    );

    const data = await response.json()
        .catch(() => null);

    return {

        status: response.status,

        data,

        headers: response.headers
    };
}

function post(endpoint, body, token) {

    return request(endpoint, {

        method: "POST",

        body,

        token
    });
}

function login(email, password) {

    return post(

        "/clients/login/password",

        {

            email,

            password
        }
    );
}

function sendLoginCode(email) {

    return post(

        "/clients/login/email/send-code",

        { email }
    );
}

function verifyLoginCode(email, code) {

    return post(

        "/clients/login/email/verify-code",

        {

            email,

            code
        }
    );
}

function requestReset(email) {

    return post(

        "/clients/password/reset/request",

        { email }
    );
}

function verifyReset(email, code) {

    return post(
        "/clients/password/reset/verify",
        {
            email,
            code
        }
    );
}

function confirmReset(email, resetToken) {

    return post(
        "/clients/password/reset/confirm",
        {
            email,
            resetToken,
            password: fixture.newPassword,
            confirmation: fixture.newPassword
        }
    );
}

function me(token) {

    return request(

        "/clients/me",

        { token }
    );
}

function logout(token) {

    return post(

        "/clients/logout",

        undefined,

        token
    );
}

// =====================================
// INDICES REAIS DO MONGODB
// =====================================

async function checkIndexes() {

    guardDatabase();

    // Criar os indices declarados no codigo.
    // Nao utilizar syncIndexes(), pois ele
    // pode remover indices existentes.

    await Client.createIndexes();

    for (const Model of [

        LoginCode,

        ResetCode,

        ResetGrant,

        CustomerSession

    ]) {

        await Model.createIndexes();

        const indexes =
            await Model.collection.indexes();

        assert.ok(

            indexes.some(index =>

                index.key?.expiresAt === 1 &&

                index.expireAfterSeconds === 0
            ),

            "Indice TTL ausente: " +
            Model.modelName
        );

        success(
            "Indice TTL confirmado: " +
            Model.modelName
        );
    }

    const clientIndexes =
        await Client.collection.indexes();

    assert.ok(

        clientIndexes.some(index =>

            index.key?.email === 1 &&

            index.unique === true
        ),

        "Indice unico de email ausente."
    );

    success("Indice unico de email confirmado");
}

// =====================================
// SERVIDOR HTTP TEMPORARIO
// =====================================

async function startServer() {

    guardDatabase();

    const app = express();

    app.use(express.json());

    app.use(
        "/clients",
        clientsRouter
    );

    // Rota exclusiva dos testes para verificar
    // o middleware real dos funcionarios.

    app.get(

        "/approval/employee",

        employeeAuth,

        (req, res) => {

            return res.send({
                allowed: true
            });
        }
    );

    app.use((error, req, res, next) => {

        const status =
            error.statusCode || 500;

        console.error(

            "[HTTP ERROR]",

            req.method,

            req.path,

            error.name
        );

        return res.status(status).send({

            message:
                "Erro durante teste de autenticacao."
        });
    });

    server = await new Promise(
        (resolve, reject) => {

            const instance = app.listen(

                0,

                "127.0.0.1",

                () => resolve(instance)
            );

            instance.once(
                "error",
                reject
            );
        }
    );

    baseUrl =
        "http://127.0.0.1:" +
        server.address().port;

    success("Servidor HTTP local iniciado");
}

// =====================================
// CADASTRO DE CLIENTES
// =====================================

async function createFixtures() {

    guardDatabase();

    const existing =
        await Client.countDocuments({

            email: {
                $in: [...allowedEmails]
            }
        });

    assert.ok(
        existing === 0,
        "Colisao de identificadores de teste."
    );

    fixtureStarted = true;

    for (const email of allowedEmails) {

        const response = await post(

            "/clients/signup",

            {

                name: "Cliente Approval",

                email,

                phone: "21999999999",

                password:
                    fixture.originalPassword
            }
        );

        expectStatus(
            response,
            201,
            "Cadastro"
        );

        assert.ok(
            !response.data?.password,
            "Senha exposta na resposta."
        );
    }

    const customer =
        await Client.findOne({

            email: fixture.firstEmail

        }).select("+password");

    assert.ok(
        Boolean(customer),
        "Cliente nao gravado."
    );

    assert.ok(

        customer.password !==
            fixture.originalPassword,

        "Senha armazenada sem hash."
    );

    assert.ok(

        await bcrypt.compare(

            fixture.originalPassword,

            customer.password
        ),

        "Hash bcrypt invalido."
    );

    success("Cadastro real de dois clientes");
    success("Senha protegida com bcrypt");
    success("Senha ausente na resposta HTTP");

    return customer;
}

// =====================================
// TESTAR VALIDACOES E CONSULTA
// =====================================

async function testValidation() {

    const invalid = await post(

        "/clients/signup",

        {

            email: "invalido",

            name: "AB",

            phone: "123",

            password: "123"
        }
    );

    expectStatus(
        invalid,
        400,
        "Cadastro invalido"
    );

    success("Cadastro invalido rejeitado");

    const response = await post(

        "/clients",

        {

            email:
                " " +
                fixture.firstEmail.toUpperCase() +
                " "
        }
    );

    expectStatus(
        response,
        200,
        "Consulta de conta"
    );

    assert.ok(
        response.data?.exists === true,
        "Conta normalizada nao encontrada."
    );

    success("Normalizacao de email confirmada");

    expectStatus(

        await me(),

        401,

        "Acesso sem token"
    );

    success("Rota privada bloqueia acesso sem token");
}

// =====================================
// LOGIN POR SENHA E SESSOES
// =====================================

async function testPasswordLogin(customer) {

    expectStatus(

        await login(
            fixture.firstEmail,
            "SenhaIncorreta"
        ),

        401,

        "Senha incorreta"
    );

    success("Senha incorreta rejeitada");

    const first = await login(

        fixture.firstEmail,

        fixture.originalPassword
    );

    expectStatus(
        first,
        200,
        "Login por senha"
    );

    const firstToken =
        requireToken(first);

    const second = await login(

        fixture.firstEmail,

        fixture.originalPassword
    );

    expectStatus(
        second,
        200,
        "Segunda sessao"
    );

    const secondToken =
        requireToken(second);

    assert.ok(
        firstToken !== secondToken,
        "Sessoes duplicadas."
    );

    const sessions =
        await CustomerSession.countDocuments({

            customer: customer._id,

            revokedAt: null
        });

    assert.ok(
        sessions === 2,
        "Sessoes nao registradas corretamente."
    );

    const current =
        await me(firstToken);

    expectStatus(
        current,
        200,
        "Sessao autenticada"
    );

    assert.ok(
        current.data.email === fixture.firstEmail,
        "Identidade incorreta."
    );

    assert.ok(
        !current.data.password,
        "Senha exposta em /me."
    );

    assert.ok(

        current.headers.get(
            "cache-control"
        )?.includes("no-store"),

        "Resposta privada permite cache."
    );

    success("Login por senha autenticado");
    success("Duas sessoes independentes");
    success("Sessao registrada no MongoDB");
    success("Rota privada retorna cliente correto");

    const tampered = firstToken.split(".");

    tampered[2] =

        (tampered[2][0] === "A" ? "B" : "A") +

        tampered[2].slice(1);

    expectStatus(

        await me(tampered.join(".")),

        401,

        "Token adulterado"
    );

    success("Token adulterado rejeitado");

    return {

        firstToken,

        secondToken
    };
}

// =====================================
// SEPARAR CLIENTES E FUNCIONARIOS
// =====================================

async function testPermissions(customerToken) {

    const employeeToken = jwt.sign(

        {

            _id:
                new mongoose.Types.ObjectId()
                    .toString(),

            role: "employee"
        },

        testSecret,

        {

            expiresIn: "10m"
        }
    );

    expectStatus(

        await me(employeeToken),

        401,

        "Funcionario em rota de cliente"
    );

    expectStatus(

        await request(

            "/approval/employee",

            {

                token: customerToken
            }
        ),

        403,

        "Cliente em rota de funcionario"
    );

    success("Token de funcionario rejeitado pelo catalogo");
    success("Token de cliente rejeitado pelo Management");
}

// =====================================
// LOGIN POR CODIGO
// =====================================

async function testEmailLogin(customer) {

    const email =
        fixture.firstEmail;

    expectStatus(

        await sendLoginCode(email),

        200,

        "Envio de codigo de login"
    );

    const code =
        latestEmail(email, "login");

    const stored =
        await LoginCode.findOne({

            customer: customer._id
        });

    assert.ok(
        Boolean(stored),
        "Codigo nao registrado."
    );

    assert.ok(

        stored.codeHash !== code &&

        /^[a-f0-9]{64}$/.test(
            stored.codeHash
        ),

        "Codigo sem protecao criptografica."
    );

    success("Codigo de login gerado e armazenado");

    expectStatus(

        await sendLoginCode(email),

        429,

        "Reenvio imediato"
    );

    success("Reenvio imediato bloqueado");

    const incorrect =
        code === "000000"
            ? "111111"
            : "000000";

    expectStatus(

        await verifyLoginCode(
            email,
            incorrect
        ),

        401,

        "Codigo incorreto"
    );

    success("Codigo incorreto rejeitado");

    // Disputar o mesmo codigo em duas
    // requisicoes HTTP simultaneas.

    const results = await Promise.all([

        verifyLoginCode(email, code),

        verifyLoginCode(email, code)
    ]);

    assert.ok(

        results.filter(item =>
            item.status === 200
        ).length === 1,

        "Mais de um consumo permitido."
    );

    assert.ok(

        results.filter(item =>
            item.status === 401
        ).length === 1,

        "Consumo simultaneo nao bloqueado."
    );

    const authenticated = results.find(
        item => item.status === 200
    );

    const token =
        requireToken(authenticated);

    expectStatus(

        await me(token),

        200,

        "Sessao por codigo"
    );

    success("Login por codigo autenticado");
    success("Consumo atomico confirmado no MongoDB");

    expectStatus(

        await verifyLoginCode(
            email,
            code
        ),

        401,

        "Codigo reutilizado"
    );

    success("Reutilizacao de codigo bloqueada");

    // O codigo de login nunca deve
    // autorizar uma troca de senha.

    expectStatus(

        await verifyReset(
            email,
            code
        ),

        401,

        "Codigo de login usado em recuperacao"
    );

    success("Codigo de login nao redefine senha");

    return token;
}

// =====================================
// RECUPERACAO DE SENHA
// =====================================

async function testPasswordReset(
    customer,
    previousTokens
) {

    const email = fixture.firstEmail;

    const requested = await requestReset(email);

    expectStatus(
        requested,
        202,
        "Solicitacao de recuperacao"
    );

    assertNoToken(requested);

    assert.ok(
        !requested.data?.resetToken,
        "Autorizacao emitida antecipadamente."
    );

    const code = latestEmail(email, "reset");

    success("Codigo exclusivo de recuperacao emitido");

    const resetDocument = await ResetCode.findOne({
        customer: customer._id
    });

    assert.ok(
        resetDocument,
        "Codigo nao registrado."
    );

    assert.equal(
        resetDocument.status,
        "active"
    );

    success("Codigo de recuperacao registrado no MongoDB");

    const loginDocument = await LoginCode.findOne({
        customer: customer._id
    });

    assert.equal(
        loginDocument?.status,
        "consumed"
    );

    success("Colecoes de login e recuperacao independentes");

    // =================================
    // BLOQUEAR LOGIN COM CODIGO RESET
    // =================================

    expectStatus(
        await verifyLoginCode(email, code),
        401,
        "Codigo de recuperacao usado para login"
    );

    success("Codigo de recuperacao nao permite login");

    // =================================
    // BLOQUEAR ALTERACAO DIRETA
    // =================================

    const direct = await post(
        "/clients/password/reset/confirm",
        {
            email,
            code,
            password: fixture.newPassword,
            confirmation: fixture.newPassword
        }
    );

    expectStatus(
        direct,
        401,
        "Alteracao sem autorizacao"
    );

    success("Codigo de seis digitos nao substitui autorizacao");

    // =================================
    // CODIGO INCORRETO
    // =================================

    const incorrect =
        code === "000000" ? "111111" : "000000";

    expectStatus(
        await verifyReset(email, incorrect),
        401,
        "Codigo incorreto"
    );

    assert.equal(
        await ResetGrant.countDocuments({
            customer: customer._id
        }),
        0
    );

    success("Codigo incorreto nao gera autorizacao");

    // =================================
    // CONFIRMAR CODIGO
    // =================================

    const verified = await verifyReset(email, code);

    expectStatus(
        verified,
        200,
        "Confirmacao do codigo"
    );

    assertNoToken(verified);

    const resetToken = verified.data?.resetToken;

    assert.ok(
        typeof resetToken === "string" &&
        /^[a-f0-9]{64}$/.test(resetToken),
        "Autorizacao temporaria invalida."
    );

    assert.equal(
        verified.data.expiresInSeconds,
        600
    );

    assert.ok(
        verified.headers.get("cache-control")?.includes("no-store"),
        "Resposta de autorizacao permite cache."
    );

    success("Codigo confirmado gera autorizacao de 10 minutos");
    success("Resposta da autorizacao nao permite cache");

    // =================================
    // HASH NO MONGODB
    // =================================

    const tokenHash = crypto
        .createHash("sha256")
        .update(resetToken)
        .digest("hex");

    const grant = await ResetGrant.findOne({
        _id: tokenHash,
        customer: customer._id
    });

    assert.ok(
        grant,
        "Autorizacao nao encontrada."
    );

    assert.equal(
        await ResetGrant.countDocuments({
            _id: resetToken
        }),
        0
    );

    assert.equal(
        grant.passwordVersion,
        customer.passwordVersion ?? 0
    );

    assert.ok(
        grant.expiresAt.getTime() > Date.now()
    );

    success("Autorizacao protegida por hash SHA-256");

    // =================================
    // CONSUMO DO CODIGO ORIGINAL
    // =================================

    const consumedCode = await ResetCode.findOne({
        customer: customer._id
    });

    assert.equal(
        consumedCode.status,
        "consumed"
    );

    expectStatus(
        await verifyReset(email, code),
        401,
        "Codigo reutilizado"
    );

    success("Confirmacao consome o codigo original");

    // =================================
    // AUTORIZACAO NAO E JWT
    // =================================

    expectStatus(
        await me(resetToken),
        401,
        "Autorizacao usada como JWT"
    );

    success("Autorizacao de recuperacao nao permite login");

    // =================================
    // ISOLAMENTO ENTRE CLIENTES
    // =================================

    expectStatus(
        await confirmReset(
            fixture.secondEmail,
            resetToken
        ),
        401,
        "Autorizacao de outro cliente"
    );

    success("Autorizacao vinculada ao cliente correto");

    // =================================
    // EXPIRACAO DA AUTORIZACAO
    // =================================

    guardDatabase();

    const expiredToken =
        crypto.randomBytes(32).toString("hex");

    const expiredHash = crypto
        .createHash("sha256")
        .update(expiredToken)
        .digest("hex");

    await ResetGrant.create({
        _id: expiredHash,
        customer: customer._id,
        passwordVersion: customer.passwordVersion ?? 0,
        expiresAt: new Date(Date.now() - 1000)
    });

    expectStatus(
        await confirmReset(email, expiredToken),
        401,
        "Autorizacao expirada"
    );

    success("Autorizacao expirada rejeitada pelo backend");

    // =================================
    // CONFIRMACAO DIVERGENTE
    // =================================

    const mismatch = await post(
        "/clients/password/reset/confirm",
        {
            email,
            resetToken,
            password: fixture.newPassword,
            confirmation: "ConfirmacaoDiferente"
        }
    );

    expectStatus(
        mismatch,
        400,
        "Confirmacao divergente"
    );

    assert.ok(
        await ResetGrant.exists({
            _id: tokenHash,
            customer: customer._id
        }),
        "Confirmacao divergente consumiu autorizacao."
    );

    success("Confirmacao divergente preserva autorizacao valida");

    // =================================
    // REDEFINICOES SIMULTANEAS
    // =================================

    const results = await Promise.all([
        confirmReset(email, resetToken),
        confirmReset(email, resetToken)
    ]);

    assert.equal(
        results.filter(item => item.status === 200).length,
        1,
        "Mais de uma redefinicao autorizada."
    );

    assert.equal(
        results.filter(item => item.status === 401).length,
        1,
        "Consumo simultaneo nao bloqueado."
    );

    const reset = results.find(
        item => item.status === 200
    );

    assertNoToken(reset);

    assert.ok(
        !reset.data?.resetToken
    );

    assert.equal(
        await ResetGrant.countDocuments({
            _id: tokenHash
        }),
        0
    );

    success("Consumo atomico da autorizacao confirmado no MongoDB");

    // =================================
    // VERIFICAR NOVA SENHA
    // =================================

    const updated = await Client.findById(
        customer._id
    ).select("+password");

    assert.ok(
        await bcrypt.compare(
            fixture.newPassword,
            updated.password
        )
    );

    assert.ok(
        !await bcrypt.compare(
            fixture.originalPassword,
            updated.password
        )
    );

    assert.equal(
        updated.passwordVersion,
        1
    );

    success("Nova senha gravada com bcrypt");
    success("Senha anterior invalidada");
    success("Recuperacao nao emite JWT");

    // =================================
    // BLOQUEAR REUTILIZACAO
    // =================================

    expectStatus(
        await confirmReset(email, resetToken),
        401,
        "Autorizacao reutilizada"
    );

    success("Autorizacao utilizada uma unica vez");

    // =================================
    // INVALIDAR SESSOES ANTIGAS
    // =================================

    for (const token of previousTokens) {

        expectStatus(
            await me(token),
            401,
            "Sessao anterior a troca de senha"
        );
    }

    success("Todas as sessoes anteriores invalidadas");

    expectStatus(
        await login(email, fixture.originalPassword),
        401,
        "Login com senha anterior"
    );

    success("Login com senha anterior rejeitado");

    // =================================
    // NOTIFICACAO DE SEGURANCA
    // =================================

    const notifications = messages.filter(
        message =>
            message.to === email &&
            /senha foi alterada/i.test(message.subject)
    );

    assert.equal(
        notifications.length,
        1
    );

    success("Uma unica notificacao de troca de senha gerada");

    // =================================
    // LOGIN COM NOVA SENHA
    // =================================

    const current = await login(
        email,
        fixture.newPassword
    );

    expectStatus(
        current,
        200,
        "Login com nova senha"
    );

    const token = requireToken(current);

    expectStatus(
        await me(token),
        200,
        "Nova sessao"
    );

    success("Login com nova senha aprovado");

    return token;
}

// =====================================
// LOGOUT INDIVIDUAL
// =====================================

async function testLogout(firstToken) {

    const response = await login(

        fixture.firstEmail,

        fixture.newPassword
    );

    expectStatus(
        response,
        200,
        "Sessao adicional"
    );

    const secondToken =
        requireToken(response);

    expectStatus(

        await logout(firstToken),

        200,

        "Logout"
    );

    expectStatus(

        await me(firstToken),

        401,

        "Sessao revogada"
    );

    expectStatus(

        await me(secondToken),

        200,

        "Sessao independente"
    );

    success("Logout revoga somente a sessao atual");
    success("Outro dispositivo permanece conectado");

    return secondToken;
}

// =====================================
// EXPIRACAO DE CODIGO
// =====================================

async function testExpiration() {

    const email =
        fixture.secondEmail;

    const customer =
        await Client.findOne({ email });

    expectStatus(

        await sendLoginCode(email),

        200,

        "Emissao para teste de expiracao"
    );

    const code =
        latestEmail(email, "login");

    // Alterar somente o registro criado
    // para o segundo cliente ficticio.

    guardDatabase();

    await LoginCode.updateOne(

        {

            _id: customer._id,

            customer: customer._id
        },

        {

            $set: {

                expiresAt:
                    new Date(Date.now() - 1000)
            }
        }
    );

    expectStatus(

        await verifyLoginCode(
            email,
            code
        ),

        401,

        "Codigo expirado"
    );

    success("Codigo expirado rejeitado");
}

// =====================================
// FALHA NO ENVIO
// =====================================

async function testDeliveryFailure() {

    simulateEmailFailure = true;

    const email =
        fixture.secondEmail;

    try {

        const response =
            await requestReset(email);

        expectStatus(

            response,

            202,

            "Resposta generica de recuperacao"
        );

        assertNoToken(response);

        const customer =
            await Client.findOne({ email });

        const code =
            await ResetCode.findOne({

                customer: customer._id
            });

        assert.ok(

            code?.status === "failed",

            "Falha de envio deixou codigo ativo."
        );

        success("Falha do Resend invalida a emissao");

    } finally {

        simulateEmailFailure = false;
    }
}

// =====================================
// CONTA DESATIVADA
// =====================================

async function testDisabledAccount(
    customer,
    token
) {

    guardDatabase();

    await Client.updateOne(

        {

            _id: customer._id,

            email: fixture.firstEmail
        },

        {

            $set: {
                active: false
            }
        }
    );

    expectStatus(

        await me(token),

        403,

        "Sessao de conta desativada"
    );

    expectStatus(

        await login(

            fixture.firstEmail,

            fixture.newPassword
        ),

        403,

        "Login de conta desativada"
    );

    success("Conta desativada perde acesso");
}

// =====================================
// LIMPEZA EXCLUSIVA DOS TESTES
// =====================================

async function cleanup() {

    if (!fixtureStarted) {

        return;
    }

    guardDatabase();

    const customers =
        await Client.find({

            email: {

                $in: [...allowedEmails]
            }

        }).select("_id email").lean();

    const ids =
        customers.map(item => item._id);

    if (ids.length > 0) {

        for (const Model of [

            LoginCode,

            ResetCode,

            ResetGrant,

            CustomerSession

        ]) {

            await Model.deleteMany({

                customer: {
                    $in: ids
                }
            });
        }

        await Client.deleteMany({

            _id: {
                $in: ids
            },

            email: {
                $in: [...allowedEmails]
            }
        });
    }

    const remaining =
        await Client.countDocuments({

            email: {

                $in: [...allowedEmails]
            }
        });

    assert.ok(

        remaining === 0,

        "Registros de teste permaneceram no banco."
    );

    console.log(
        "[OK] Clientes e sessoes de teste removidos"
    );
}

// =====================================
// EXECUCAO PRINCIPAL
// =====================================

async function main() {

    try {

        await mongoose.connect(

            APPROVAL_URI,

            {

                autoIndex: false,

                autoCreate: false,

                serverSelectionTimeoutMS: 10000
            }
        );

        guardDatabase();

        console.log(
            "[OK] MongoDB de aprovacao conectado"
        );

        console.log(
            "\n=== INDICES MONGODB ==="
        );

        await checkIndexes();

        await startServer();

        console.log(
            "\n=== CADASTRO E VALIDACAO ==="
        );

        const customer =
            await createFixtures();

        await testValidation();

        console.log(
            "\n=== LOGIN E PERMISSOES ==="
        );

        const sessions =
            await testPasswordLogin(customer);

        await testPermissions(
            sessions.firstToken
        );

        console.log(
            "\n=== LOGIN POR EMAIL ==="
        );

        const emailToken =
            await testEmailLogin(customer);

        console.log(
            "\n=== RECUPERACAO DE SENHA ==="
        );

        const newToken =
            await testPasswordReset(

                customer,

                [

                    sessions.firstToken,

                    sessions.secondToken,

                    emailToken
                ]
            );

        console.log(
            "\n=== LOGOUT ==="
        );

        const remainingToken =
            await testLogout(newToken);

        console.log(
            "\n=== EXPIRACAO E FALHAS ==="
        );

        await testExpiration();

        await testDeliveryFailure();

        console.log(
            "\n=== CONTA DESATIVADA ==="
        );

        await testDisabledAccount(

            customer,

            remainingToken
        );

    } finally {

        try {

            if (server) {

                await new Promise(resolve => {

                    server.close(resolve);

                    server.closeAllConnections?.();
                });
            }

            await cleanup();

        } finally {

            await mongoose.disconnect();
        }
    }

    console.log(
        "\n====================================="
    );

    console.log(
        "AUTH.5A - INTEGRACAO REAL APROVADA"
    );

    console.log(
        "====================================="
    );

    console.log(
        "Validacoes aprovadas:",
        passed
    );

    console.log("MongoDB real: APROVADO");
    console.log("Rotas HTTP reais: APROVADAS");
    console.log("Cadastro: APROVADO");
    console.log("Login por senha: APROVADO");
    console.log("Login por codigo: APROVADO");
    console.log("Recuperacao de senha: APROVADA");
    console.log("Consumo atomico: APROVADO");
    console.log("Sessao JWT: APROVADA");
    console.log("Logout individual: APROVADO");
    console.log("Indices TTL: CONFIRMADOS");
    console.log("Conta desativada: BLOQUEADA");
    console.log("Resend: SIMULADO");
    console.log("Emails reais enviados: NAO");
    console.log("Dados de teste: REMOVIDOS");
    console.log("Banco de producao acessado: NAO");
    console.log("Arquivo .env alterado: NAO");
    console.log("Mercado Pago acionado: NAO");
    console.log("Uber Direct acionada: NAO");
}

main().catch(error => {

    console.error(
        "\n[ERRO] AUTH.5A nao aprovada."
    );

    // Nao imprimir credenciais, tokens,
    // codigos ou documentos do banco.

    if (error instanceof assert.AssertionError) {

        console.error(error.message);

    } else {

        console.error(
            "Tipo:",
            error.name
        );

        console.error(
            "Codigo:",
            error.code || "NA"
        );
    }

    console.error(
        "Identificador dos testes:",
        suffix
    );

    process.exitCode = 1;
});

// AUTH.5C.2 UPDATED

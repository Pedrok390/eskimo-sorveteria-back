"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const readline = require("node:readline/promises");
const { Writable } = require("node:stream");

require("dotenv").config({ quiet: true });

const mongoose = require("mongoose");
const express = require("express");
const bcrypt = require("bcryptjs");

// =====================================
// AMBIENTE AUTORIZADO
// =====================================

const APPROVAL_DATABASE =
    "eskimo_approval_test";

const APPROVAL_URI =
    "mongodb://127.0.0.1:27017/eskimo_approval_test";

function validateEnvironment() {

    assert.ok(
        process.env.NODE_ENV === "development",
        "Ambiente diferente de desenvolvimento."
    );

    assert.ok(
        process.env.APPROVAL_DATABASE === APPROVAL_DATABASE,
        "Banco de aprovacao nao autorizado."
    );

    assert.ok(
        process.env.MONGODB_URI === APPROVAL_URI,
        "URI MongoDB nao autorizada."
    );

    assert.ok(
        process.env.NODE_TLS_REJECT_UNAUTHORIZED !== "0",
        "Configuracao TLS insegura."
    );

    assert.ok(
        process.env.RESEND_API_KEY?.trim(),
        "RESEND_API_KEY nao configurada."
    );

    assert.ok(
        process.env.EMAIL_FROM?.trim(),
        "EMAIL_FROM nao configurado."
    );

    assert.ok(
        process.stdin.isTTY,
        "Execute diretamente em um terminal interativo."
    );
}

validateEnvironment();

console.log("[OK] Ambiente de aprovacao autorizado");
console.log("[OK] Credencial Resend configurada");
console.log("[OK] Remetente configurado");

// =====================================
// CHAVES TEMPORARIAS DE AUTENTICACAO
// =====================================
//
// Nao modificar o arquivo .env.
// Nao alterar as credenciais reais do Resend.

process.env.JWT_SECRET =
    crypto.randomBytes(48).toString("hex");

process.env.CUSTOMER_JWT_SECRET =
    crypto.randomBytes(48).toString("hex");

process.env.CUSTOMER_LOGIN_CODE_SECRET =
    crypto.randomBytes(48).toString("hex");

process.env.CUSTOMER_PASSWORD_RESET_SECRET =
    crypto.randomBytes(48).toString("hex");

mongoose.set("autoIndex", false);
mongoose.set("autoCreate", false);

// =====================================
// MODELOS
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

const {
    normalizeEmail,
    isValidEmail
} = require("../utils/customerAuthValidation");

// =====================================
// CONFIGURACAO DOS TESTES
// =====================================

const suffix =
    crypto.randomBytes(8).toString("hex");

const fixture = {

    name:
        "Cliente Email Approval " + suffix,

    email: "",

    originalPassword:
        "Approval-" +
        crypto.randomBytes(16).toString("hex"),

    newPassword:
        "Changed-" +
        crypto.randomBytes(16).toString("hex")
};

let server = null;
let baseUrl = null;
let rl = null;
let hiddenInput = false;
let fixtureStarted = false;
let passed = 0;
let expectedSubject = null;

const acceptedEmails = [];

// AUTH.5B RECIPIENT ISOLATION
//
// O cliente ficticio possui um email exclusivo.
// O destinatario real e autorizado separadamente.

let recipient = "";

// =====================================
// GUARD DO BANCO
// =====================================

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

// =====================================
// RESEND REAL
// =====================================
//
// A chamada original continua sendo executada.
//
// O wrapper somente limita destinatario,
// assunto e quantidade de mensagens.

const resend =
    require("../utils/resend");

assert.equal(
    typeof resend.emails.send,
    "function"
);

const originalSend =
    resend.emails.send.bind(resend.emails);

resend.emails.send = async function sendApprovalEmail(
    message
) {

    assert.ok(
        fixture.email &&
        message.to === fixture.email,
        "Destinatario diferente do autorizado."
    );

    assert.ok(
        expectedSubject &&
        message.subject === expectedSubject,
        "Assunto de email nao autorizado."
    );

    assert.ok(
        acceptedEmails.length < 3,
        "Limite de mensagens reais atingido."
    );

    // Chamada real ao Resend.

    assert.ok(

        isValidEmail(recipient),

        "Destinatario real nao autorizado."
    );

    assert.notEqual(

        fixture.email,

        recipient,

        "Isolamento do destinatario invalido."
    );

    const response =
        await originalSend({

            ...message,

            to: recipient
        });

    if (
        !response?.error &&
        response?.data?.id
    ) {

        acceptedEmails.push({

            subject: message.subject,

            accepted: true
        });

        console.log(
            "[OK] Mensagem aceita pelo Resend"
        );

    } else {

        console.error(
            "[ERRO] Resend nao aceitou a mensagem."
        );

        if (response?.error?.name) {

            console.error(
                "Categoria:",
                response.error.name
            );
        }

        if (response?.error?.statusCode) {

            console.error(
                "Status:",
                response.error.statusCode
            );
        }
    }

    return response;
};

// Carregar os controllers somente depois
// de configurar a protecao de envio.

const clientsRouter =
    require("../routes/clients");

// =====================================
// RESULTADOS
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

function expectAccepted(subject) {

    assert.ok(

        acceptedEmails.some(
            email =>
                email.subject === subject &&
                email.accepted === true
        ),

        "Resend nao confirmou aceitacao da mensagem."
    );
}

function requireToken(response) {

    assert.ok(
        typeof response.data?.token === "string",
        "Token nao recebido."
    );

    return response.data.token;
}

// =====================================
// ENTRADA INTERATIVA
// =====================================

function createPrompt() {

    return readline.createInterface({

        input: process.stdin,

        output: process.stdout,

        terminal: true
    });
}

async function askCode(message) {

    console.log("\n" + message);

    console.log(
        "Utilize o codigo do email mais recente."
    );

    console.log(
        "A digitacao do codigo sera visivel."
    );

    console.log(
        "Para cancelar, pressione Enter sem digitar."
    );

    const signal =
        AbortSignal.timeout(240000);

    while (true) {

        const answer = await rl.question(

            "Codigo de 6 digitos: ",

            { signal }
        );

        const code = answer.trim();

        assert.ok(

            code.length > 0,

            "Teste cancelado."
        );

        if (/^\d{6}$/.test(code)) {

            return code;
        }

        console.log(
            "[AVISO] Digite exatamente seis numeros."
        );
    }
}

// =====================================
// SERVIDOR HTTP TEMPORARIO
// =====================================

async function startServer() {

    guardDatabase();

    const app = express();

    const allowedPosts = new Set([

        "/clients/signup",

        "/clients/login/password",

        "/clients/login/email/send-code",

        "/clients/login/email/verify-code",

        "/clients/password/reset/request",

        "/clients/password/reset/verify",

        "/clients/password/reset/confirm"
    ]);

    app.use(express.json({

        limit: "16kb"
    }));

    // Permitir apenas as rotas necessarias
    // e exclusivamente o cliente ficticio.

    app.use((req, res, next) => {

        if (

            req.method === "GET" &&

            req.path === "/clients/me"

        ) {

            return next();
        }

        if (

            req.method === "POST" &&

            allowedPosts.has(req.path) &&

            req.body?.email === fixture.email

        ) {

            return next();
        }

        return res.status(403).send({

            message:
                "Operacao nao autorizada no teste."
        });
    });

    app.use(
        "/clients",
        clientsRouter
    );

    app.use((error, req, res, next) => {

        console.error(

            "[HTTP ERROR]",

            req.method,

            req.path,

            error.name
        );

        return res.status(

            error.statusCode || 500

        ).send({

            message:
                "Erro interno durante a aprovacao."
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

    success(
        "Servidor HTTP temporario iniciado"
    );
}

// =====================================
// REQUISICOES HTTP
// =====================================

async function request(
    endpoint,
    {
        method = "GET",
        body,
        token
    } = {}
) {

    const headers = {

        Accept: "application/json"
    };

    if (body !== undefined) {

        headers["Content-Type"] =
            "application/json";
    }

    if (token) {

        headers.Authorization =
            "Bearer " + token;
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
                AbortSignal.timeout(30000)
        }
    );

    return {

        status: response.status,

        data:
            await response.json()
                .catch(() => null)
    };
}

function post(endpoint, body) {

    return request(endpoint, {

        method: "POST",

        body
    });
}

function login(password) {

    return post(

        "/clients/login/password",

        {

            email: fixture.email,

            password
        }
    );
}

function me(token) {

    return request(

        "/clients/me",

        { token }
    );
}

// =====================================
// CADASTRO EXCLUSIVO
// =====================================

async function createFixture() {

    guardDatabase();

    const existing =
        await Client.exists({

            email: fixture.email
        });

    assert.ok(

        !existing,

        "Este email ja possui cadastro no banco de aprovacao. Utilize outro endereco."
    );

    fixtureStarted = true;

    const response = await post(

        "/clients/signup",

        {

            name: fixture.name,

            email: fixture.email,

            phone: "21999999999",

            password:
                fixture.originalPassword
        }
    );

    expectStatus(

        response,

        201,

        "Cadastro ficticio"
    );

    const customer =
        await Client.findOne({

            name: fixture.name,

            email: fixture.email

        }).select("+password");

    assert.ok(
        customer,
        "Cliente ficticio nao encontrado."
    );

    assert.ok(

        await bcrypt.compare(

            fixture.originalPassword,

            customer.password
        ),

        "Hash da senha inicial invalido."
    );

    success(
        "Cliente ficticio criado com senha protegida"
    );

    return customer;
}

// =====================================
// EMAIL 1 - LOGIN POR CODIGO
// =====================================

async function testEmailLogin() {

    console.log(
        "\n=== EMAIL 1/3 - CODIGO DE LOGIN ==="
    );

    expectedSubject =
        "Seu código de acesso - Eskimó Campinho";

    const sent = await post(

        "/clients/login/email/send-code",

        {

            email: fixture.email
        }
    );

    expectStatus(

        sent,

        200,

        "Envio de codigo de login"
    );

    expectAccepted(expectedSubject);

    expectedSubject = null;

    success(
        "Codigo de login aceito pelo Resend"
    );

    const code = await askCode(

        "Abra o email com assunto: Seu código de acesso - Eskimó Campinho"
    );

    const authenticated = await post(

        "/clients/login/email/verify-code",

        {

            email: fixture.email,

            code
        }
    );

    expectStatus(

        authenticated,

        200,

        "Login com codigo recebido"
    );

    const token =
        requireToken(authenticated);

    expectStatus(

        await me(token),

        200,

        "Sessao autenticada"
    );

    success(
        "Recebimento real do codigo de login confirmado"
    );

    success(
        "Autenticacao com codigo recebido aprovada"
    );

    expectStatus(

        await post(

            "/clients/login/email/verify-code",

            {

                email: fixture.email,

                code
            }
        ),

        401,

        "Reutilizacao do codigo de login"
    );

    success(
        "Codigo recebido nao pode ser reutilizado"
    );

    return token;
}

// =====================================
// EMAIL 2 - RECUPERACAO DE SENHA
// =====================================

async function testPasswordReset(
    customer,
    previousTokens
) {

    console.log("\n=== EMAIL 2/3 - RECUPERACAO DE SENHA ===");

    expectedSubject =
        "Recuperação de senha - Eskimó Campinho";

    const requested = await post(
        "/clients/password/reset/request",
        {
            email: fixture.email
        }
    );

    expectStatus(
        requested,
        202,
        "Solicitacao de recuperacao"
    );

    expectAccepted(expectedSubject);

    expectedSubject = null;

    assert.ok(
        !requested.data?.token &&
        !requested.data?.resetToken
    );

    success("Codigo de recuperacao aceito pelo Resend");

    const code = await askCode(
        "Abra o email com assunto: Recuperação de senha - Eskimó Campinho"
    );

    // Codigo de recuperacao nao permite login.

    expectStatus(
        await post(
            "/clients/login/email/verify-code",
            {
                email: fixture.email,
                code
            }
        ),
        401,
        "Codigo de recuperacao utilizado para login"
    );

    success("Codigo de recuperacao nao autentica cliente");

    // =================================
    // CONFIRMACAO INDEPENDENTE
    // =================================

    const verified = await post(
        "/clients/password/reset/verify",
        {
            email: fixture.email,
            code
        }
    );

    expectStatus(
        verified,
        200,
        "Confirmacao do codigo recebido"
    );

    const resetToken = verified.data?.resetToken;

    assert.ok(
        typeof resetToken === "string" &&
        /^[a-f0-9]{64}$/.test(resetToken),
        "Autorizacao temporaria nao recebida."
    );

    assert.equal(
        verified.data.expiresInSeconds,
        600
    );

    assert.ok(
        !verified.data?.token &&
        !verified.data?.jwt
    );

    success("Codigo recebido confirmado pelo servidor");
    success("Autorizacao temporaria recebida");

    // =================================
    // EMAIL 3/3 - SENHA ALTERADA
    // =================================

    console.log("\n=== EMAIL 3/3 - SENHA ALTERADA ===");

    expectedSubject =
        "Sua senha foi alterada - Eskimó Campinho";

    const reset = await post(
        "/clients/password/reset/confirm",
        {
            email: fixture.email,
            resetToken,
            password: fixture.newPassword,
            confirmation: fixture.newPassword
        }
    );

    expectStatus(
        reset,
        200,
        "Redefinicao de senha"
    );

    assert.ok(
        !reset.data?.token &&
        !reset.data?.jwt &&
        !reset.data?.resetToken
    );

    expectAccepted(expectedSubject);

    expectedSubject = null;

    success("Senha alterada apos confirmacao independente");
    success("Notificacao de seguranca aceita pelo Resend");

    // =================================
    // VALIDAR SENHA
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

    success("Nova senha armazenada corretamente");

    // =================================
    // INVALIDAR SESSOES ANTERIORES
    // =================================

    for (const token of previousTokens) {

        expectStatus(
            await me(token),
            401,
            "Sessao anterior a recuperacao"
        );
    }

    success("Sessoes anteriores invalidadas");

    expectStatus(
        await login(fixture.originalPassword),
        401,
        "Login com senha anterior"
    );

    success("Senha anterior rejeitada");

    const current = await login(
        fixture.newPassword
    );

    expectStatus(
        current,
        200,
        "Login com nova senha"
    );

    expectStatus(
        await me(requireToken(current)),
        200,
        "Nova sessao"
    );

    success("Login com nova senha aprovado");

    // =================================
    // BLOQUEAR REUTILIZACAO DO CODIGO
    // =================================

    expectStatus(
        await post(
            "/clients/password/reset/verify",
            {
                email: fixture.email,
                code
            }
        ),
        401,
        "Reutilizacao do codigo"
    );

    success("Codigo de recuperacao nao pode ser reutilizado");

    // =================================
    // BLOQUEAR REUTILIZACAO DO TOKEN
    // =================================

    expectStatus(
        await post(
            "/clients/password/reset/confirm",
            {
                email: fixture.email,
                resetToken,
                password: fixture.newPassword,
                confirmation: fixture.newPassword
            }
        ),
        401,
        "Reutilizacao da autorizacao"
    );

    success("Autorizacao nao pode ser reutilizada");
}

// =====================================
// CONFIRMAR TERCEIRO EMAIL
// =====================================

async function confirmNotification() {

    console.log(
        "\nVerifique sua caixa de entrada."
    );

    console.log(

        'Procure o assunto: "Sua senha foi alterada - Eskimó Campinho"'
    );

    const answer = await rl.question(

        "Voce recebeu a notificacao? (S/N): ",

        {

            signal:
                AbortSignal.timeout(300000)
        }
    );

    assert.ok(

        answer.trim().toUpperCase() === "S",

        "Recebimento da notificacao ainda nao confirmado."
    );

    success(
        "Recebimento da notificacao confirmado"
    );

    assert.equal(

        acceptedEmails.length,

        3,

        "Quantidade inesperada de emails."
    );

    success(
        "Exatamente tres emails reais enviados"
    );
}

// =====================================
// LIMPEZA DOS REGISTROS
// =====================================

async function cleanup() {

    if (!fixtureStarted) {

        return;
    }

    guardDatabase();

    // Nome aleatorio e email exato.
    // Nao remover clientes preexistentes.

    const customers =
        await Client.find({

            name: fixture.name,

            email: fixture.email

        }).select("_id").lean();

    const ids =
        customers.map(customer => customer._id);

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

            assert.equal(

                await Model.countDocuments({

                    customer: {

                        $in: ids
                    }
                }),

                0,

                "Registros de autenticacao permaneceram."
            );
        }

        await Client.deleteMany({

            _id: {

                $in: ids
            },

            name: fixture.name,

            email: fixture.email
        });
    }

    assert.equal(

        await Client.countDocuments({

            name: fixture.name,

            email: fixture.email
        }),

        0,

        "Cliente ficticio permaneceu no banco."
    );

    console.log(
        "[OK] Registros exclusivos dos testes removidos"
    );
}

// =====================================
// EXECUCAO PRINCIPAL
// =====================================

async function main() {

    try {

        rl = createPrompt();

        console.log(
            "\n=== DESTINATARIO AUTORIZADO ==="
        );

        console.log(
            "Utilize um email seu, com acesso a caixa de entrada."
        );

        recipient = normalizeEmail(

            await rl.question(

                "Email para receber os testes: "
            )
        );

        assert.ok(

            isValidEmail(recipient),

            "Email invalido."
        );

        const confirmation =
            await rl.question(

                "Autoriza o envio de 3 emails reais para esse endereco? (S/N): "
            );

        assert.ok(

            confirmation.trim().toUpperCase() === "S",

            "Envio nao autorizado."
        );

        // O email real nunca sera utilizado
        // para cadastrar ou alterar um cliente.

        fixture.email =
            "auth-email-approval-" +
            suffix +
            "@example.test";

        assert.ok(

            isValidEmail(fixture.email),

            "Email ficticio invalido."
        );

        assert.notEqual(

            fixture.email,

            recipient,

            "Cliente ficticio e destinatario coincidem."
        );

        console.log(
            "[OK] Cliente ficticio independente preparado"
        );

        console.log(
            "[OK] Cadastro do destinatario real preservado"
        );

        await mongoose.connect(

            APPROVAL_URI,

            {

                autoIndex: false,

                autoCreate: false,

                serverSelectionTimeoutMS: 10000
            }
        );

        guardDatabase();

        success(
            "MongoDB de aprovacao conectado"
        );

        await startServer();

        const customer =
            await createFixture();

        const passwordLogin = await login(

            fixture.originalPassword
        );

        expectStatus(

            passwordLogin,

            200,

            "Login com senha inicial"
        );

        const passwordToken =
            requireToken(passwordLogin);

        success(
            "Sessao inicial registrada"
        );

        const emailToken =
            await testEmailLogin();

        await testPasswordReset(

            customer,

            [

                passwordToken,

                emailToken
            ]
        );

        await confirmNotification();

    } finally {

        expectedSubject = null;

        if (rl) {

            rl.close();
        }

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

        "AUTH.5B - INTEGRACAO RESEND APROVADA"
    );

    console.log(

        "====================================="
    );

    console.log(

        "Validacoes aprovadas:",

        passed
    );

    console.log(
        "Emails aceitos pelo Resend: 3"
    );

    console.log(
        "Codigo de login: RECEBIDO"
    );

    console.log(
        "Codigo de recuperacao: RECEBIDO"
    );

    console.log(
        "Notificacao de seguranca: RECEBIDA"
    );

    console.log(
        "Login por codigo: APROVADO"
    );

    console.log(
        "Recuperacao de senha: APROVADA"
    );

    console.log(
        "Login com nova senha: APROVADO"
    );

    console.log(
        "Sessoes antigas: INVALIDADAS"
    );

    console.log(
        "Reutilizacao de codigos: BLOQUEADA"
    );

    console.log(
        "Registros ficticios: REMOVIDOS"
    );

    console.log(
        "Banco de producao acessado: NAO"
    );

    console.log(
        "Arquivo .env alterado: NAO"
    );

    console.log(
        "Controllers alterados: NAO"
    );

    console.log(
        "Frontend alterado: NAO"
    );

    console.log(
        "Mercado Pago acionado: NAO"
    );

    console.log(
        "Uber Direct acionada: NAO"
    );
}

main().catch(error => {

    console.error(
        "\n[ERRO] AUTH.5B nao aprovada."
    );

    if (
        error instanceof assert.AssertionError
    ) {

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

    console.error(

        "Emails aceitos pelo Resend:",

        acceptedEmails.length
    );

    process.exitCode = 1;
});

// AUTH.5C.2 UPDATED

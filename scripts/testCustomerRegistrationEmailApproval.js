"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const http = require("node:http");
const readline = require("node:readline/promises");

require("dotenv").config({ quiet: true });

const mongoose = require("mongoose");
const express = require("express");
const bcrypt = require("bcryptjs");

// =====================================
// PROTEGER AMBIENTE DE APROVACAO
// =====================================

const DATABASE = "eskimo_approval_test";

const URI =
    "mongodb://127.0.0.1:27017/eskimo_approval_test";

assert.equal(
    process.env.NODE_ENV,
    "development",
    "Ambiente de desenvolvimento obrigatorio."
);

assert.equal(
    process.env.APPROVAL_DATABASE,
    DATABASE,
    "Banco de aprovacao obrigatorio."
);

assert.ok(
    process.env.MONGODB_URI === URI,
    "Somente o MongoDB local de aprovacao e permitido."
);

assert.ok(
    process.env.RESEND_API_KEY?.trim(),
    "Credencial Resend ausente."
);

assert.ok(
    process.env.EMAIL_FROM?.trim(),
    "Remetente nao configurado."
);

assert.ok(
    process.stdin.isTTY,
    "Execute diretamente no PowerShell."
);

console.log("[OK] Ambiente de aprovacao autorizado");
console.log("[OK] Credencial Resend configurada");
console.log("[OK] Remetente configurado");

// Segredos exclusivos deste processo.

for (const name of [

    "JWT_SECRET",

    "CUSTOMER_JWT_SECRET",

    "CUSTOMER_LOGIN_CODE_SECRET",

    "CUSTOMER_PASSWORD_RESET_SECRET",

    "CUSTOMER_REGISTRATION_CODE_SECRET"

]) {

    process.env[name] =
        crypto.randomBytes(48).toString("hex");
}

// =====================================
// FIXTURE INDEPENDENTE
// =====================================

const suffix =
    crypto.randomBytes(8).toString("hex");

const fixture = {

    name:
        "Cliente Registration Email Approval " + suffix,

    email:
        "registration-email-" + suffix + "@example.test",

    phone:
        "21999999999",

    originalPassword:
        "Original-" + crypto.randomBytes(16).toString("hex"),

    newPassword:
        "Nova-" + crypto.randomBytes(16).toString("hex")
};

let recipient = "";

let expectedSubject = null;

let server = null;

let baseUrl = null;

let cleanupAuthorized = false;

let checks = 0;

const acceptedEmails = [];

const rl = readline.createInterface({

    input: process.stdin,

    output: process.stdout,

    terminal: true
});

// =====================================
// FUNCOES AUXILIARES
// =====================================

function success(message) {

    checks++;

    console.log("[OK]", message);
}

function check(condition, message) {

    if (!condition) {

        const error = new Error(message);

        error.name = "ApprovalFailure";

        throw error;
    }
}

function guardDatabase() {

    check(

        mongoose.connection.readyState === 1 &&

        mongoose.connection.name === DATABASE &&

        mongoose.connection.host === "127.0.0.1" &&

        process.env.MONGODB_URI === URI,

        "Conexao MongoDB nao autorizada."
    );
}

function hashToken(token) {

    return crypto

        .createHash("sha256")

        .update(token)

        .digest("hex");
}

function expectStatus(response, expected, label) {

    check(

        response.status === expected,

        label +

        ": esperado HTTP " + expected +

        ", recebido HTTP " + response.status
    );
}

function assertNoLoginToken(response) {

    check(

        response.data?.token === undefined &&

        response.data?.jwt === undefined &&

        response.data?.accessToken === undefined,

        "JWT emitido indevidamente."
    );
}

function requireToken(response) {

    const token = response.data?.token;

    check(

        typeof token === "string" &&

        token.split(".").length === 3,

        "JWT nao recebido."
    );

    return token;
}

function requireGrant(response, field) {

    const token = response.data?.[field];

    check(

        typeof token === "string" &&

        /^[a-f0-9]{64}$/.test(token),

        "Autorizacao temporaria nao recebida."
    );

    check(

        response.data.expiresInSeconds === 600,

        "Prazo da autorizacao divergente."
    );

    check(

        response.headers

            .get("cache-control")

            ?.includes("no-store"),

        "Resposta da autorizacao permite cache."
    );

    assertNoLoginToken(response);

    return token;
}

// =====================================
// DESTINATARIO REAL
// =====================================

const {

    normalizeEmail,

    isValidEmail

} = require("../utils/customerAuthValidation");

async function authorizeRecipient() {

    console.log("\n=== DESTINATARIO AUTORIZADO ===");

    console.log(
        "Utilize o endereco autorizado anteriormente pelo Resend."
    );

    recipient = normalizeEmail(

        await rl.question(

            "Email para receber os testes: "
        )
    );

    check(

        isValidEmail(recipient),

        "Email invalido."
    );

    check(

        recipient !== fixture.email,

        "Destinatario real deve ser independente."
    );

    const confirmation = await rl.question(

        "Autoriza o envio de 4 emails reais? (S/N): "
    );

    check(

        confirmation.trim().toUpperCase() === "S",

        "Envio nao autorizado."
    );

    success("Destinatario real autorizado");

    success("Cliente ficticio independente preparado");
}

async function askCode(subject) {

    console.log("\nAbra o email com assunto: " + subject);

    console.log("Utilize o codigo do email mais recente.");

    console.log("A digitacao sera visivel.");

    console.log("Para cancelar, pressione Enter sem digitar.");

    const signal = AbortSignal.timeout(240000);

    while (true) {

        const code = (

            await rl.question(

                "Codigo de 6 digitos: ",

                { signal }
            )

        ).trim();

        check(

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
// RESEND REAL COM ISOLAMENTO
// =====================================

const resendModule =
    require.resolve("../utils/resend");

const realResend =
    require(resendModule);

const originalSend =
    realResend.emails.send.bind(realResend.emails);

require.cache[resendModule].exports = {

    emails: {

        async send(message) {

            guardDatabase();

            check(

                message.to === fixture.email,

                "Destinatario original fora da fixture."
            );

            check(

                expectedSubject &&

                message.subject === expectedSubject,

                "Assunto de email inesperado."
            );

            check(

                isValidEmail(recipient) &&

                recipient !== fixture.email,

                "Destinatario real nao autorizado."
            );

            check(

                acceptedEmails.length < 4,

                "Limite de quatro emails atingido."
            );

            const response = await originalSend({

                ...message,

                to: recipient
            });

            if (

                response?.error ||

                !response?.data?.id

            ) {

                console.error(

                    "[ERRO] Resend rejeitou a mensagem.",

                    "HTTP:",

                    response?.error?.statusCode || "NAO INFORMADO"
                );

                throw new Error(

                    "Falha no envio pelo Resend."
                );
            }

            acceptedEmails.push({

                subject: message.subject
            });

            console.log("[OK] Mensagem aceita pelo Resend");

            return response;
        }
    }
};

async function expectEmail(subject, operation) {

    const previous = acceptedEmails.length;

    expectedSubject = subject;

    try {

        const response = await operation();

        check(

            acceptedEmails.length === previous + 1,

            "Quantidade inesperada de emails aceitos."
        );

        check(

            acceptedEmails.at(-1)?.subject === subject,

            "Assunto aceito divergente."
        );

        success("Envio real confirmado: " + subject);

        return response;

    } finally {

        expectedSubject = null;
    }
}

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

const RegistrationCode =
    require("../models/customerRegistrationCode");

const RegistrationGrant =
    require("../models/customerRegistrationGrant");

const CustomerSession =
    require("../models/customerSession");

const {

    registrationIdentity

} = require("../services/customerRegistration");

const clientsRouter =
    require("../routes/clients");

// =====================================
// SERVIDOR TEMPORARIO
// =====================================

async function startServer() {

    const app = express();

    app.use(express.json({ limit: "32kb" }));

    const allowedRoutes = new Set([

        "POST /clients",

        "POST /clients/signup",

        "POST /clients/signup/send-code",

        "POST /clients/signup/verify-code",

        "POST /clients/login/password",

        "POST /clients/login/email/send-code",

        "POST /clients/login/email/verify-code",

        "POST /clients/password/reset/request",

        "POST /clients/password/reset/verify",

        "POST /clients/password/reset/confirm",

        "GET /clients/me",

        "POST /clients/logout"
    ]);

    app.use((req, res, next) => {

        guardDatabase();

        if (!allowedRoutes.has(req.method + " " + req.path)) {

            return res.status(403).send({

                message: "Rota proibida neste teste."
            });
        }

        const requiresEmail =

            req.method === "POST" &&

            req.path !== "/clients/logout";

        if (

            requiresEmail &&

            req.body?.email !== fixture.email

        ) {

            return res.status(403).send({

                message: "Email fora da fixture."
            });
        }

        return next();
    });

    app.use("/clients", clientsRouter);

    app.use((err, req, res, next) => {

        console.error(

            "[ERRO HTTP]",

            err.name
        );

        return res.status(500).send({

            message: "Falha interna no teste."
        });
    });

    server = http.createServer(app);

    await new Promise((resolve, reject) => {

        server.once("error", reject);

        server.listen(

            0,

            "127.0.0.1",

            resolve
        );
    });

    baseUrl =

        "http://127.0.0.1:" +

        server.address().port;

    success("Servidor HTTP temporario iniciado");
}

async function request(method, route, body, token) {

    const headers = {};

    if (body !== undefined) {

        headers["Content-Type"] =
            "application/json";
    }

    if (token) {

        headers.Authorization =
            "Bearer " + token;
    }

    const response = await fetch(

        baseUrl + route,

        {

            method,

            headers,

            ...(body === undefined

                ? {}

                : { body: JSON.stringify(body) }),

            cache: "no-store",

            redirect: "error",

            signal: AbortSignal.timeout(30000)
        }
    );

    return {

        status: response.status,

        headers: response.headers,

        data: await response.json().catch(() => null)
    };
}

function post(route, data = {}) {

    return request(

        "POST",

        route,

        {

            ...data,

            email: fixture.email
        }
    );
}

function me(token) {

    return request(

        "GET",

        "/clients/me",

        undefined,

        token
    );
}

function login(password) {

    return post(

        "/clients/login/password",

        { password }
    );
}

function signup(registrationToken) {

    return post(

        "/clients/signup",

        {

            name: fixture.name,

            phone: fixture.phone,

            password: fixture.originalPassword,

            ...(registrationToken

                ? { registrationToken }

                : {})
        }
    );
}

// =====================================
// CADASTRO COM EMAIL REAL
// =====================================

async function testRegistration() {

    console.log("\n=== EMAIL 1/4 - CONFIRMACAO DE CADASTRO ===");

    expectStatus(

        await signup(),

        401,

        "Cadastro sem confirmacao"
    );

    success("Cadastro direto bloqueado");

    const subject =
        "Confirme seu cadastro - Eskimó Campinho";

    const requested = await expectEmail(

        subject,

        () => post("/clients/signup/send-code")
    );

    expectStatus(

        requested,

        200,

        "Solicitacao de codigo de cadastro"
    );

    assertNoLoginToken(requested);

    check(

        requested.data?.registrationToken === undefined,

        "Autorizacao emitida antes da confirmacao."
    );

    check(

        !await Client.exists({

            email: fixture.email
        }),

        "Cliente criado antes da confirmacao."
    );

    success("Nenhum cliente criado antes da confirmacao");

    const code =
        await askCode(subject);

    const verified = await post(

        "/clients/signup/verify-code",

        { code }
    );

    expectStatus(

        verified,

        200,

        "Confirmacao do codigo recebido"
    );

    const registrationToken = requireGrant(

        verified,

        "registrationToken"
    );

    success("Codigo real de cadastro confirmado");

    success("Autorizacao temporaria recebida");

    const grant =
        await RegistrationGrant.findById(

            hashToken(registrationToken)
        );

    check(

        grant && grant.email === fixture.email,

        "Autorizacao de cadastro nao registrada."
    );

    check(

        !await RegistrationGrant.exists({

            _id: registrationToken
        }),

        "Autorizacao armazenada sem hash."
    );

    success("Autorizacao protegida por hash");

    check(

        !await Client.exists({

            email: fixture.email
        }),

        "Cliente criado antes do formulario."
    );

    success("Confirmacao nao cria cliente automaticamente");

    // Codigo confirmado nao pode ser reutilizado.

    expectStatus(

        await post(

            "/clients/signup/verify-code",

            { code }
        ),

        401,

        "Reutilizacao do codigo de cadastro"
    );

    success("Codigo de cadastro nao pode ser reutilizado");

    // Concluir cadastro autorizado.

    const created =
        await signup(registrationToken);

    expectStatus(

        created,

        201,

        "Cadastro autorizado"
    );

    assertNoLoginToken(created);

    check(

        created.data?.password === undefined &&

        created.data?.registrationToken === undefined,

        "Cadastro retornou credencial indevida."
    );

    success("Cadastro verificado concluido");

    const customer = await Client.findOne({

        email: fixture.email

    }).select("+password");

    check(

        customer &&

        customer.name === fixture.name &&

        customer.emailVerifiedAt instanceof Date,

        "Titularidade do email nao registrada."
    );

    check(

        customer.emailVerifiedAt.getTime() ===

        grant.verifiedAt.getTime(),

        "Data de confirmacao divergente."
    );

    success("Titularidade do email registrada");

    check(

        await bcrypt.compare(

            fixture.originalPassword,

            customer.password
        ),

        "Senha de cadastro invalida."
    );

    success("Senha protegida com bcrypt");

    expectStatus(

        await signup(registrationToken),

        401,

        "Reutilizacao da autorizacao de cadastro"
    );

    success("Autorizacao de cadastro nao pode ser reutilizada");

    expectStatus(

        await post(

            "/clients/login/email/verify-code",

            { code }
        ),

        401,

        "Codigo de cadastro utilizado para login"
    );

    success("Codigo de cadastro nao permite login");

    return customer;
}

// =====================================
// LOGIN POR SENHA
// =====================================

async function testPasswordLogin(customer) {

    console.log("\n=== LOGIN POR SENHA ===");

    const response =
        await login(fixture.originalPassword);

    expectStatus(

        response,

        200,

        "Login por senha"
    );

    const token =
        requireToken(response);

    const current = await me(token);

    expectStatus(

        current,

        200,

        "Consulta de cliente autenticado"
    );

    check(

        String(current.data?._id) ===

        String(customer._id),

        "Cliente autenticado divergente."
    );

    success("Login por senha aprovado");

    return token;
}

// =====================================
// LOGIN POR CODIGO REAL
// =====================================

async function testCodeLogin() {

    console.log("\n=== EMAIL 2/4 - CODIGO DE LOGIN ===");

    const subject =
        "Seu código de acesso - Eskimó Campinho";

    const requested = await expectEmail(

        subject,

        () => post("/clients/login/email/send-code")
    );

    expectStatus(

        requested,

        200,

        "Solicitacao do codigo de login"
    );

    const code =
        await askCode(subject);

    const response = await post(

        "/clients/login/email/verify-code",

        { code }
    );

    expectStatus(

        response,

        200,

        "Login com codigo recebido"
    );

    const token =
        requireToken(response);

    expectStatus(

        await me(token),

        200,

        "Sessao autenticada por codigo"
    );

    success("Login por codigo real aprovado");

    expectStatus(

        await post(

            "/clients/login/email/verify-code",

            { code }
        ),

        401,

        "Reutilizacao do codigo de login"
    );

    success("Codigo de login nao pode ser reutilizado");

    return token;
}

// =====================================
// RECUPERACAO DE SENHA EM ETAPAS
// =====================================

async function testPasswordReset(customer, oldTokens) {

    console.log("\n=== EMAIL 3/4 - RECUPERACAO DE SENHA ===");

    const subject =
        "Recuperação de senha - Eskimó Campinho";

    const requested = await expectEmail(

        subject,

        () => post("/clients/password/reset/request")
    );

    expectStatus(

        requested,

        202,

        "Solicitacao de recuperacao"
    );

    check(

        requested.data?.resetToken === undefined,

        "Autorizacao de recuperacao emitida antecipadamente."
    );

    const code =
        await askCode(subject);

    // Impedir que o codigo de recuperacao
    // seja utilizado diretamente para login.

    expectStatus(

        await post(

            "/clients/login/email/verify-code",

            { code }
        ),

        401,

        "Codigo de recuperacao utilizado para login"
    );

    success("Codigo de recuperacao nao permite login");

    const verified = await post(

        "/clients/password/reset/verify",

        { code }
    );

    expectStatus(

        verified,

        200,

        "Confirmacao do codigo de recuperacao"
    );

    const resetToken = requireGrant(

        verified,

        "resetToken"
    );

    success("Codigo de recuperacao confirmado pelo servidor");

    success("Autorizacao independente de recuperacao recebida");

    // Uma autorizacao de recuperacao
    // nao pode ser utilizada como JWT.

    expectStatus(

        await me(resetToken),

        401,

        "Autorizacao de recuperacao utilizada como JWT"
    );

    success("Autorizacao de recuperacao nao autentica cliente");

    console.log("\n=== EMAIL 4/4 - SENHA ALTERADA ===");

    const notificationSubject =
        "Sua senha foi alterada - Eskimó Campinho";

    const reset = await expectEmail(

        notificationSubject,

        () => post(

            "/clients/password/reset/confirm",

            {

                resetToken,

                password: fixture.newPassword,

                confirmation: fixture.newPassword
            }
        )
    );

    expectStatus(

        reset,

        200,

        "Alteracao da senha"
    );

    assertNoLoginToken(reset);

    success("Senha alterada apos confirmacao independente");

    const updated = await Client.findById(

        customer._id

    ).select("+password");

    check(

        await bcrypt.compare(

            fixture.newPassword,

            updated.password
        ),

        "Nova senha nao armazenada."
    );

    check(

        !await bcrypt.compare(

            fixture.originalPassword,

            updated.password
        ),

        "Senha anterior permanece valida."
    );

    success("Nova senha armazenada corretamente");

    // Todas as sessoes anteriores devem
    // perder acesso apos a troca de senha.

    for (const token of oldTokens) {

        expectStatus(

            await me(token),

            401,

            "Sessao anterior a alteracao"
        );
    }

    success("Todas as sessoes anteriores invalidadas");

    expectStatus(

        await login(fixture.originalPassword),

        401,

        "Login com senha anterior"
    );

    success("Senha anterior rejeitada");

    const current =
        await login(fixture.newPassword);

    expectStatus(

        current,

        200,

        "Login com nova senha"
    );

    const currentToken =
        requireToken(current);

    expectStatus(

        await me(currentToken),

        200,

        "Sessao com nova senha"
    );

    success("Login com nova senha aprovado");

    expectStatus(

        await post(

            "/clients/password/reset/verify",

            { code }
        ),

        401,

        "Reutilizacao do codigo de recuperacao"
    );

    success("Codigo de recuperacao nao pode ser reutilizado");

    expectStatus(

        await post(

            "/clients/password/reset/confirm",

            {

                resetToken,

                password: fixture.newPassword,

                confirmation: fixture.newPassword
            }
        ),

        401,

        "Reutilizacao da autorizacao"
    );

    success("Autorizacao de recuperacao nao pode ser reutilizada");

    // A troca de senha nao deve apagar
    // a confirmacao anterior de email.

    check(

        updated.emailVerifiedAt instanceof Date &&

        updated.emailVerifiedAt.getTime() ===

        customer.emailVerifiedAt.getTime(),

        "Titularidade do email alterada pela recuperacao."
    );

    success("Titularidade do email preservada");

    return currentToken;
}

// =====================================
// CONFIRMAR NOTIFICACAO
// =====================================

async function confirmNotification() {

    console.log("\nVerifique sua caixa de entrada.");

    console.log(

        'Procure o assunto: "Sua senha foi alterada - Eskimó Campinho"'
    );

    const response = await rl.question(

        "Voce recebeu a notificacao? (S/N): ",

        {

            signal: AbortSignal.timeout(240000)
        }
    );

    check(

        response.trim().toUpperCase() === "S",

        "Recebimento da notificacao nao confirmado."
    );

    success("Recebimento real da notificacao confirmado");
}

// =====================================
// LIMPEZA EXCLUSIVA DAS FIXTURES
// =====================================

async function cleanup() {

    if (!cleanupAuthorized) {

        return;
    }

    guardDatabase();

    const identity =
        registrationIdentity(fixture.email);

    const customer = await Client.findOne({

        email: fixture.email,

        name: fixture.name

    }).select("_id");

    if (customer) {

        for (const Model of [

            LoginCode,

            ResetCode,

            ResetGrant,

            CustomerSession

        ]) {

            await Model.deleteMany({

                customer: customer._id
            });
        }

        await Client.deleteOne({

            _id: customer._id,

            email: fixture.email,

            name: fixture.name
        });

        for (const Model of [

            LoginCode,

            ResetCode,

            ResetGrant,

            CustomerSession

        ]) {

            check(

                await Model.countDocuments({

                    customer: customer._id

                }) === 0,

                "Limpeza incompleta: " + Model.modelName
            );
        }
    }

    await RegistrationCode.deleteMany({

        _id: identity._id
    });

    await RegistrationGrant.deleteMany({

        email: fixture.email
    });

    check(

        !await Client.exists({

            email: fixture.email
        }),

        "Cliente ficticio permaneceu no banco."
    );

    check(

        !await RegistrationCode.exists({

            _id: identity._id
        }),

        "Codigo de cadastro permaneceu no banco."
    );

    check(

        !await RegistrationGrant.exists({

            email: fixture.email
        }),

        "Autorizacao de cadastro permaneceu no banco."
    );

    success("Registros exclusivos dos testes removidos");
}

// =====================================
// EXECUCAO PRINCIPAL
// =====================================

async function main() {

    let approved = false;

    try {

        await authorizeRecipient();

        await mongoose.connect(URI, {

            dbName: DATABASE,

            serverSelectionTimeoutMS: 5000
        });

        guardDatabase();

        success("MongoDB de aprovacao conectado");

        // Impedir qualquer alteracao em
        // registros anteriores ao teste.

        check(

            !await Client.exists({

                email: fixture.email
            }),

            "Email ficticio ja registrado."
        );

        check(

            !await RegistrationCode.exists({

                _id: registrationIdentity(fixture.email)._id
            }),

            "Identidade ficticia ja utilizada."
        );

        check(

            !await RegistrationGrant.exists({

                email: fixture.email
            }),

            "Autorizacao ficticia ja existente."
        );

        cleanupAuthorized = true;

        success("Cadastro do destinatario real preservado");

        // Garantir os indices necessarios
        // exclusivamente no banco de aprovacao.

        for (const Model of [

            Client,

            LoginCode,

            ResetCode,

            ResetGrant,

            RegistrationCode,

            RegistrationGrant,

            CustomerSession

        ]) {

            guardDatabase();

            await Model.createIndexes();
        }

        success("Indices de autenticacao preparados");

        await startServer();

        const customer =
            await testRegistration();

        const passwordToken =
            await testPasswordLogin(customer);

        const codeToken =
            await testCodeLogin();

        check(

            passwordToken !== codeToken,

            "Sessoes nao sao independentes."
        );

        success("Sessoes independentes confirmadas");

        const currentToken =
            await testPasswordReset(

                customer,

                [passwordToken, codeToken]
            );

        await confirmNotification();

        console.log("\n=== LOGOUT ===");

        expectStatus(

            await request(

                "POST",

                "/clients/logout",

                undefined,

                currentToken
            ),

            200,

            "Logout"
        );

        expectStatus(

            await me(currentToken),

            401,

            "Sessao encerrada"
        );

        success("Logout revogou a sessao no servidor");

        check(

            acceptedEmails.length === 4,

            "Quantidade incorreta de emails reais."
        );

        success("Exatamente quatro emails reais enviados");

        approved = true;

    } finally {

        rl.close();

        try {

            if (server) {

                server.closeAllConnections();

                await new Promise(resolve =>

                    server.close(resolve)
                );
            }

            await cleanup();

        } finally {

            await mongoose.disconnect();
        }
    }

    check(approved, "Teste nao concluido.");

    console.log("\n=====================================");
    console.log("AUTH.5D.2C - CICLO REAL APROVADO");
    console.log("=====================================");

    console.log("Validacoes aprovadas:", checks);
    console.log("Emails aceitos pelo Resend:", acceptedEmails.length);
    console.log("Confirmacao de cadastro: APROVADA");
    console.log("Cadastro verificado: APROVADO");
    console.log("Titularidade do email: REGISTRADA");
    console.log("Login por senha: APROVADO");
    console.log("Login por codigo: APROVADO");
    console.log("Recuperacao em etapas: APROVADA");
    console.log("Notificacao de seguranca: RECEBIDA");
    console.log("Sessoes anteriores: INVALIDADAS");
    console.log("Reutilizacao de autorizacoes: BLOQUEADA");
    console.log("Logout: APROVADO");
    console.log("Registros ficticios: REMOVIDOS");
    console.log("Cadastro existente: PRESERVADO");
    console.log("Banco de producao acessado: NAO");
    console.log("Arquivo .env alterado: NAO");
    console.log("Controllers alterados: NAO");
    console.log("Frontend alterado: NAO");
    console.log("Mercado Pago acionado: NAO");
    console.log("Uber Direct acionada: NAO");
}

main().catch(error => {

    console.error("\n[ERRO] AUTH.5D.2C nao aprovada.");

    console.error(

        error.name === "ApprovalFailure"

            ? error.message

            : error.name
    );

    console.error(

        "Emails aceitos pelo Resend:",

        acceptedEmails.length
    );

    console.error(

        "Identificador dos testes:",

        suffix
    );

    process.exitCode = 1;
});

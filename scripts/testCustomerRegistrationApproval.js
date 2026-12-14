"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const http = require("node:http");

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

    "Banco de aprovacao nao autorizado."
);

assert.equal(

    process.env.MONGODB_URI,

    URI,

    "Somente o MongoDB local de aprovacao e permitido."
);

console.log("[OK] Ambiente de aprovacao autorizado");

// Segredos exclusivos deste processo.
// Nenhuma alteracao no arquivo .env.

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

process.env.EMAIL_FROM =
    "Eskimó Approval <approval@example.test>";

// =====================================
// FIXTURES EXCLUSIVAS
// =====================================

const suffix =
    crypto.randomBytes(8).toString("hex");

const fixtureName =
    "Cliente Registration Approval " + suffix;

const emails = {

    primary:
        "registration-" + suffix + "-primary@example.test",

    other:
        "registration-" + suffix + "-other@example.test",

    expired:
        "registration-" + suffix + "-expired@example.test",

    direct:
        "registration-" + suffix + "-direct@example.test",

    legacy:
        "registration-" + suffix + "-legacy@example.test"
};

const allowedEmails =
    new Set(Object.values(emails));

const password =
    "Approval-" + crypto.randomBytes(16).toString("hex");

const messages = [];

let checks = 0;

let server = null;

let baseUrl = null;

let cleanupAuthorized = false;

// =====================================
// ISOLAR COMPLETAMENTE O RESEND
// =====================================

const resendModule =
    require.resolve("../utils/resend");

require.cache[resendModule] = {

    id: resendModule,

    filename: resendModule,

    loaded: true,

    exports: {

        emails: {

            async send(message) {

                assert.ok(

                    allowedEmails.has(message.to),

                    "Destinatario fora das fixtures."
                );

                assert.ok(

                    messages.length < 10,

                    "Limite de mensagens simuladas excedido."
                );

                messages.push({

                    to: message.to,

                    subject: message.subject,

                    text: message.text || "",

                    html: message.html || ""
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

console.log("[OK] Resend substituido por simulacao local");

// =====================================
// MODELOS REAIS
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
// FUNCOES AUXILIARES
// =====================================

function success(message) {

    checks++;

    console.log("[OK]", message);
}

function guardDatabase() {

    assert.equal(

        mongoose.connection.readyState,

        1,

        "MongoDB desconectado."
    );

    assert.equal(

        mongoose.connection.name,

        DATABASE,

        "Banco conectado nao autorizado."
    );

    assert.equal(

        mongoose.connection.host,

        "127.0.0.1",

        "Servidor MongoDB nao autorizado."
    );

    assert.equal(

        process.env.MONGODB_URI,

        URI
    );
}

function hashToken(token) {

    return crypto

        .createHash("sha256")

        .update(token)

        .digest("hex");
}

function registrationData(email, registrationToken) {

    return {

        name: fixtureName,

        email,

        phone: "21999999999",

        password,

        ...(registrationToken

            ? { registrationToken }

            : {})
    };
}

function expectStatus(result, expected, label) {

    assert.equal(

        result.status,

        expected,

        label +

        ": esperado HTTP " +

        expected +

        ", recebido HTTP " +

        result.status
    );
}

function assertNoLoginToken(result) {

    assert.equal(result.data?.token, undefined);

    assert.equal(result.data?.jwt, undefined);

    assert.equal(result.data?.accessToken, undefined);
}

function extractRegistrationCode(email) {

    const message = messages

        .filter(item =>

            item.to === email &&

            item.subject ===
                "Confirme seu cadastro - Eskimó Campinho"
        )

        .at(-1);

    assert.ok(

        message,

        "Mensagem de cadastro nao encontrada."
    );

    // Extrair exclusivamente da versao texto.
    // O HTML possui cores hexadecimais que
    // podem ser confundidas com o codigo.

    const text = String(message.text || "");

    const matches = [

        ...text.matchAll(

            /^SEU CÓDIGO DE CONFIRMAÇÃO:\s*(\d{6})[ \t]*\r?$/gmi
        )
    ];

    assert.equal(

        matches.length,

        1,

        "Codigo de cadastro nao identificado no texto."
    );

    const code = matches[0][1];

    assert.match(

        code,

        /^\d{6}$/
    );

    // Confirmar que o mesmo codigo aparece
    // corretamente na versao HTML.

    const html = String(message.html || "");

    const codePattern = new RegExp(

        "<div\\b[^>]*>\\s*" +

        code +

        "\\s*</div>",

        "i"
    );

    assert.ok(

        codePattern.test(html),

        "Codigo do HTML diferente do texto."
    );

    assert.ok(

        html.includes("cid:eskimo-brand-logo"),

        "Logo incorporada ausente."
    );

    return code;
}

// =====================================
// SERVIDOR HTTP TEMPORARIO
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

        "POST /clients/login/email/verify-code",

        "POST /clients/password/reset/verify",

        "GET /clients/me",

        "POST /clients/logout"
    ]);

    app.use((req, res, next) => {

        guardDatabase();

        const route =
            req.method + " " + req.path;

        if (!allowedRoutes.has(route)) {

            return res.status(403).send({

                message: "Rota proibida neste teste."
            });
        }

        if (

            req.body?.email &&

            !allowedEmails.has(

                String(req.body.email).trim().toLowerCase()
            )

        ) {

            return res.status(403).send({

                message: "Email fora das fixtures."
            });
        }

        return next();
    });

    app.use("/clients", clientsRouter);

    app.use((err, req, res, next) => {

        // Nao exibir codigos, tokens ou senhas.

        console.error(

            "[ERRO HTTP]",

            err.name,

            typeof err.code === "number"

                ? err.code

                : ""
        );

        return res.status(500).send({

            message: "Falha interna no teste."
        });
    });

    server = http.createServer(app);

    await new Promise((resolve, reject) => {

        server.once("error", reject);

        server.listen(0, "127.0.0.1", resolve);
    });

    baseUrl =

        "http://127.0.0.1:" +

        server.address().port;

    success("Servidor HTTP local iniciado");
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

            signal: AbortSignal.timeout(15000)
        }
    );

    const data = await response.json()

        .catch(() => null);

    return {

        status: response.status,

        headers: response.headers,

        data
    };
}

const post = (route, body) =>
    request("POST", route, body);

const sendCode = email =>
    post("/clients/signup/send-code", { email });

const verifyCode = (email, code) =>
    post("/clients/signup/verify-code", { email, code });

const signup = (email, token) =>
    post("/clients/signup", registrationData(email, token));

// =====================================
// CONFERIR INDICES REAIS
// =====================================

async function validateIndexes() {

    guardDatabase();

    const models = [

        LoginCode,

        ResetCode,

        ResetGrant,

        RegistrationCode,

        RegistrationGrant,

        CustomerSession
    ];

    for (const Model of models) {

        await Model.createIndexes();

        const indexes =
            await Model.collection.indexes();

        assert.ok(

            indexes.some(index =>

                index.key.expiresAt === 1 &&

                index.expireAfterSeconds === 0
            ),

            "Indice TTL ausente: " + Model.modelName
        );

        success(

            "Indice TTL confirmado: " +

            Model.modelName
        );
    }

    await Client.createIndexes();

    const indexes =
        await Client.collection.indexes();

    assert.ok(

        indexes.some(index =>

            index.key.email === 1 &&

            index.unique === true
        ),

        "Indice unico de email ausente."
    );

    success("Indice unico de email confirmado");

    assert.equal(

        new Set([

            LoginCode.collection.name,

            ResetCode.collection.name,

            RegistrationCode.collection.name

        ]).size,

        3
    );

    success("Colecoes de codigos independentes");
}

// =====================================
// TESTAR CADASTRO DIRETO
// =====================================

async function testDirectSignup() {

    const result =
        await signup(emails.direct);

    expectStatus(

        result,

        401,

        "Cadastro sem confirmacao"
    );

    assert.ok(

        !await Client.exists({

            email: emails.direct
        })
    );

    success("Cadastro direto sem autorizacao bloqueado");
}

// =====================================
// SOLICITACAO E CONFIRMACAO
// =====================================

async function testRegistrationCode() {

    const email = emails.primary;

    const response = await sendCode(email);

    expectStatus(

        response,

        200,

        "Solicitacao de codigo"
    );

    assertNoLoginToken(response);

    assert.equal(

        response.data?.registrationToken,

        undefined
    );

    assert.ok(

        !await Client.exists({ email })
    );

    success("Solicitacao de codigo nao cria cliente");

    assert.equal(messages.length, 1);

    const code =
        extractRegistrationCode(email);

    const identity =
        registrationIdentity(email);

    const challenge =
        await RegistrationCode.findById(identity._id);

    assert.ok(challenge);

    assert.equal(challenge.status, "active");

    assert.match(challenge.codeHash, /^[a-f0-9]{64}$/);

    assert.notEqual(challenge.codeHash, code);

    success("Codigo armazenado como hash no MongoDB");

    // Reenvio imediato.

    expectStatus(

        await sendCode(email),

        429,

        "Reenvio imediato"
    );

    assert.equal(messages.length, 1);

    success("Reenvio imediato bloqueado");

    // Codigo incorreto.

    const incorrect =
        code === "000000" ? "111111" : "000000";

    expectStatus(

        await verifyCode(email, incorrect),

        401,

        "Codigo incorreto"
    );

    assert.equal(

        await RegistrationGrant.countDocuments({ email }),

        0
    );

    success("Codigo incorreto nao gera autorizacao");

    // Codigo de outro email.

    expectStatus(

        await verifyCode(emails.other, code),

        401,

        "Codigo utilizado em outro email"
    );

    success("Codigo de outro email rejeitado");

    // Confirmacao correta.

    const verified =
        await verifyCode(email, code);

    expectStatus(

        verified,

        200,

        "Confirmacao correta"
    );

    assertNoLoginToken(verified);

    const token =
        verified.data?.registrationToken;

    assert.ok(

        typeof token === "string" &&

        /^[a-f0-9]{64}$/.test(token),

        "Autorizacao de cadastro invalida."
    );

    assert.equal(

        verified.data.expiresInSeconds,

        600
    );

    assert.ok(

        verified.headers

            .get("cache-control")

            ?.includes("no-store")
    );

    success("Autorizacao temporaria de 10 minutos emitida");

    success("Resposta da autorizacao nao permite cache");

    assert.ok(

        !await Client.exists({ email })
    );

    success("Confirmacao do codigo ainda nao cria cliente");

    // Conferir armazenamento da autorizacao.

    const grant =
        await RegistrationGrant.findById(hashToken(token));

    assert.ok(grant);

    assert.equal(grant.email, email);

    assert.ok(grant.verifiedAt instanceof Date);

    assert.ok(grant.expiresAt.getTime() > Date.now());

    assert.ok(

        !await RegistrationGrant.exists({ _id: token })
    );

    success("Autorizacao protegida por hash SHA-256");

    // Codigo original consumido.

    const consumed =
        await RegistrationCode.findById(identity._id);

    assert.equal(consumed.status, "consumed");

    expectStatus(

        await verifyCode(email, code),

        401,

        "Reutilizacao do codigo"
    );

    success("Codigo confirmado nao pode ser reutilizado");

    // Autorizacao nao funciona como JWT.

    expectStatus(

        await request(

            "GET",

            "/clients/me",

            undefined,

            token
        ),

        401,

        "Autorizacao usada como JWT"
    );

    success("Autorizacao de cadastro nao permite login");

    // Autorizacao vinculada ao email.

    expectStatus(

        await signup(emails.other, token),

        401,

        "Autorizacao utilizada em outro email"
    );

    assert.ok(

        await RegistrationGrant.exists({

            _id: hashToken(token),

            email
        })
    );

    success("Autorizacao vinculada ao email correto");

    return {

        token,

        code,

        verifiedAt: grant.verifiedAt
    };
}

// =====================================
// AUTORIZACAO EXPIRADA
// =====================================

async function testExpiredGrant() {

    const email = emails.expired;

    expectStatus(

        await sendCode(email),

        200,

        "Solicitacao para teste de expiracao"
    );

    const verified = await verifyCode(

        email,

        extractRegistrationCode(email)
    );

    expectStatus(

        verified,

        200,

        "Confirmacao para teste de expiracao"
    );

    const token =
        verified.data?.registrationToken;

    assert.match(token, /^[a-f0-9]{64}$/);

    guardDatabase();

    const modified =
        await RegistrationGrant.updateOne(

            {

                _id: hashToken(token),

                email
            },

            {

                $set: {

                    expiresAt:
                        new Date(Date.now() - 1000)
                }
            }
        );

    assert.equal(modified.modifiedCount, 1);

    expectStatus(

        await signup(email, token),

        401,

        "Autorizacao expirada"
    );

    assert.ok(

        !await Client.exists({ email })
    );

    success("Autorizacao expirada rejeitada");
}

// =====================================
// CADASTROS SIMULTANEOS
// =====================================

async function testConcurrentSignup(authorization) {

    const email = emails.primary;

    const results = await Promise.all([

        signup(email, authorization.token),

        signup(email, authorization.token)
    ]);

    assert.equal(

        results.filter(item =>

            item.status === 201

        ).length,

        1,

        "Mais de um cadastro foi autorizado."
    );

    assert.equal(

        results.filter(item =>

            item.status === 401 || item.status === 409

        ).length,

        1
    );

    const created =
        results.find(item => item.status === 201);

    assertNoLoginToken(created);

    assert.equal(created.data?.password, undefined);

    assert.equal(created.data?.registrationToken, undefined);

    success("Somente um cadastro simultaneo autorizado");

    assert.equal(

        await Client.countDocuments({ email }),

        1
    );

    success("Somente um cliente gravado no MongoDB");

    const customer = await Client.findOne({

        email

    }).select("+password");

    assert.ok(customer);

    assert.ok(customer.emailVerifiedAt instanceof Date);

    assert.equal(

        customer.emailVerifiedAt.getTime(),

        authorization.verifiedAt.getTime()
    );

    success("Data real da confirmacao registrada");

    assert.ok(

        await bcrypt.compare(password, customer.password)
    );

    assert.notEqual(customer.password, password);

    success("Senha protegida com bcrypt");

    assert.ok(

        !await RegistrationGrant.exists({

            _id: hashToken(authorization.token)
        })
    );

    success("Autorizacao consumida removida do banco");

    expectStatus(

        await signup(email, authorization.token),

        401,

        "Reutilizacao da autorizacao"
    );

    success("Autorizacao nao pode ser reutilizada");

    // Nova solicitacao para conta existente.

    expectStatus(

        await sendCode(email),

        409,

        "Cadastro de conta existente"
    );

    success("Conta existente nao inicia novo cadastro");

    return customer;
}

// =====================================
// ISOLAMENTO DOS CODIGOS
// =====================================

async function testCodeIsolation(authorization) {

    expectStatus(

        await post(

            "/clients/login/email/verify-code",

            {

                email: emails.primary,

                code: authorization.code
            }
        ),

        401,

        "Codigo de cadastro utilizado para login"
    );

    success("Codigo de cadastro nao permite login");

    expectStatus(

        await post(

            "/clients/password/reset/verify",

            {

                email: emails.primary,

                code: authorization.code
            }
        ),

        401,

        "Codigo de cadastro utilizado em recuperacao"
    );

    success("Codigo de cadastro nao permite recuperar senha");
}

// =====================================
// VALIDAR LOGIN
// =====================================

async function testLogin(email, customerId) {

    const login = await post(

        "/clients/login/password",

        {

            email,

            password
        }
    );

    expectStatus(

        login,

        200,

        "Login com senha"
    );

    const token = login.data?.token;

    assert.ok(

        typeof token === "string" &&

        token.split(".").length === 3
    );

    const me = await request(

        "GET",

        "/clients/me",

        undefined,

        token
    );

    expectStatus(me, 200, "Consulta da conta");

    assert.equal(

        String(me.data._id),

        String(customerId)
    );

    assert.equal(me.data.email, email);

    const logout = await request(

        "POST",

        "/clients/logout",

        undefined,

        token
    );

    expectStatus(logout, 200, "Logout");

    expectStatus(

        await request(

            "GET",

            "/clients/me",

            undefined,

            token
        ),

        401,

        "Sessao encerrada"
    );
}

// =====================================
// CLIENTES ANTERIORES AO NOVO CADASTRO
// =====================================

async function testLegacyCustomer() {

    guardDatabase();

    // Simular exclusivamente um cliente antigo.
    // Nenhum cadastro existente sera modificado.

    const customer = await Client.create({

        name: fixtureName,

        email: emails.legacy,

        phone: "21999999999",

        password: await bcrypt.hash(password, 10)
    });

    assert.ok(!customer.emailVerifiedAt);

    await testLogin(emails.legacy, customer._id);

    const updated =
        await Client.findById(customer._id);

    assert.ok(!updated.emailVerifiedAt);

    success("Cliente antigo continua autenticando");

    success("Titularidade antiga nao preenchida artificialmente");

    expectStatus(

        await sendCode(emails.legacy),

        409,

        "Novo cadastro sobre cliente antigo"
    );

    success("Cadastro antigo protegido contra sobrescrita");
}

// =====================================
// LIMPEZA EXCLUSIVA DAS FIXTURES
// =====================================

async function cleanup() {

    if (!cleanupAuthorized) {

        return;
    }

    guardDatabase();

    const customers = await Client.find({

        email: {

            $in: [...allowedEmails]
        },

        name: fixtureName

    }).select("_id");

    const customerIds =
        customers.map(customer => customer._id);

    const registrationIds = [...allowedEmails]

        .map(email => registrationIdentity(email)._id);

    if (customerIds.length > 0) {

        for (const Model of [

            LoginCode,

            ResetCode,

            ResetGrant,

            CustomerSession

        ]) {

            await Model.deleteMany({

                customer: {

                    $in: customerIds
                }
            });
        }
    }

    await RegistrationCode.deleteMany({

        _id: {

            $in: registrationIds
        }
    });

    await RegistrationGrant.deleteMany({

        email: {

            $in: [...allowedEmails]
        }
    });

    await Client.deleteMany({

        _id: {

            $in: customerIds
        },

        name: fixtureName,

        email: {

            $in: [...allowedEmails]
        }
    });

    assert.equal(

        await RegistrationGrant.countDocuments({

            email: { $in: [...allowedEmails] }
        }),

        0
    );

    assert.equal(

        await RegistrationCode.countDocuments({

            _id: { $in: registrationIds }
        }),

        0
    );

    assert.equal(

        await Client.countDocuments({

            email: { $in: [...allowedEmails] },

            name: fixtureName
        }),

        0
    );

    success("Registros exclusivos dos testes removidos");
}

// =====================================
// EXECUCAO PRINCIPAL
// =====================================

async function main() {

    let approved = false;

    try {

        await mongoose.connect(URI, {

            dbName: DATABASE,

            serverSelectionTimeoutMS: 5000
        });

        guardDatabase();

        console.log("[OK] MongoDB de aprovacao conectado");

        // Confirmar que nenhum email ficticio
        // ou identidade ja pertence a outro teste.

        assert.equal(

            await Client.countDocuments({

                email: { $in: [...allowedEmails] }
            }),

            0
        );

        assert.equal(

            await RegistrationGrant.countDocuments({

                email: { $in: [...allowedEmails] }
            }),

            0
        );

        assert.equal(

            await RegistrationCode.countDocuments({

                _id: {

                    $in: [...allowedEmails]

                        .map(email =>

                            registrationIdentity(email)._id
                        )
                }
            }),

            0
        );

        cleanupAuthorized = true;

        console.log("\n=== INDICES MONGODB ===");

        await validateIndexes();

        await startServer();

        console.log("\n=== CADASTRO SEM CONFIRMACAO ===");

        await testDirectSignup();

        console.log("\n=== CONFIRMACAO DE EMAIL ===");

        const authorization =
            await testRegistrationCode();

        console.log("\n=== AUTORIZACAO EXPIRADA ===");

        await testExpiredGrant();

        console.log("\n=== CADASTROS SIMULTANEOS ===");

        const customer =
            await testConcurrentSignup(authorization);

        console.log("\n=== ISOLAMENTO DOS CODIGOS ===");

        await testCodeIsolation(authorization);

        console.log("\n=== LOGIN DO NOVO CLIENTE ===");

        await testLogin(emails.primary, customer._id);

        success("Novo cliente autenticado corretamente");

        console.log("\n=== COMPATIBILIDADE LEGADA ===");

        await testLegacyCustomer();

        assert.equal(

            messages.length,

            2,

            "Quantidade inesperada de mensagens."
        );

        success("Somente duas mensagens simuladas geradas");

        approved = true;

    } finally {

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

    assert.ok(approved);

    console.log("\n=====================================");
    console.log("AUTH.5D.2B - CADASTRO INTEGRADO APROVADO");
    console.log("=====================================");

    console.log("Validacoes aprovadas:", checks);
    console.log("MongoDB real: APROVADO");
    console.log("Rotas HTTP reais: APROVADAS");
    console.log("Confirmacao obrigatoria: APROVADA");
    console.log("Cadastro direto: BLOQUEADO");
    console.log("Autorizacao temporaria: APROVADA");
    console.log("Hash SHA-256: APROVADO");
    console.log("Consumo simultaneo: APROVADO");
    console.log("Isolamento de codigos: APROVADO");
    console.log("Indices TTL: CONFIRMADOS");
    console.log("Login de novos clientes: APROVADO");
    console.log("Compatibilidade legada: APROVADA");
    console.log("Resend: SIMULADO");
    console.log("Emails reais enviados: NAO");
    console.log("Registros ficticios: REMOVIDOS");
    console.log("Banco de producao acessado: NAO");
    console.log("Arquivo .env alterado: NAO");
    console.log("Mercado Pago acionado: NAO");
    console.log("Uber Direct acionada: NAO");
}

main().catch(error => {

    console.error("\n[ERRO] AUTH.5D.2B nao aprovada.");

    console.error(

        error instanceof assert.AssertionError

            ? error.message.split("\n")[0]

            : error.name + " - codigo: " +

                (typeof error.code === "number"

                    ? error.code

                    : "NAO INFORMADO")
    );

    console.error("Identificador dos testes:", suffix);

    process.exitCode = 1;
});

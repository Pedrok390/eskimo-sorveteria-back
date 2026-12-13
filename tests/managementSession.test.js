
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET =
    crypto.randomBytes(48).toString("hex");

const {

    normalizeEmail,

    validNewPassword,

    generateTemporaryPassword,

    temporaryPasswordValid,

    sessionAllowed,

    issueSession,

    serializeUser

} = require("../services/auth/managementSession");

const ID = "111111111111111111111111";

function fixture() {

    return {

        _id: ID,

        name: "Funcionario de teste",

        email: "employee@example.invalid",

        role: "employee",

        active: true,

        store: "222222222222222222222222",

        authVersion: 0,

        mustChangePassword: false
    };
}

function decode(token) {

    return jwt.verify(
        token,
        process.env.JWT_SECRET
    );
}

function temporaryFixture() {

    return {

        ...fixture(),

        mustChangePassword: true,

        temporaryPasswordExpiresAt:
            new Date(Date.now() + 3600000)
    };
}

test("E-mail normalizado", () => {

    assert.equal(

        normalizeEmail(" Teste@Example.com "),

        "teste@example.com"
    );

    assert.equal(normalizeEmail("invalid"), null);
});

test("Senha nova exige pelo menos 12 caracteres", () => {

    assert.equal(validNewPassword("12345678"), false);

    assert.equal(validNewPassword("abcdefghijkl"), true);
});

test("Senha nova respeita limite do bcrypt", () => {

    assert.equal(

        validNewPassword("a".repeat(73)),

        false
    );
});

test("Senhas temporarias sao aleatorias", () => {

    const values = new Set(

        Array.from(

            { length: 100 },

            generateTemporaryPassword
        )
    );

    assert.ok(values.size >= 95);

    for (const value of values) {

        assert.match(value, /^\d{6}$/);
    }
});

test("Conta normal recebe token administrativo", () => {

    const user = fixture();

    const result = issueSession(user);

    assert.equal(result.mustChangePassword, false);

    assert.equal(

        sessionAllowed(user, decode(result.token)),

        true
    );
});

test("Token legado permanece valido para conta antiga", () => {

    const user = fixture();

    delete user.authVersion;

    const token = jwt.sign({

        _id: ID,

        role: "employee"

    }, process.env.JWT_SECRET, {

        expiresIn: 3600
    });

    assert.equal(

        sessionAllowed(user, decode(token)),

        true
    );
});

test("Funcionario inativo perde acesso", () => {

    const user = fixture();

    const token = decode(issueSession(user).token);

    user.active = false;

    assert.equal(sessionAllowed(user, token), false);
});

test("Token antigo invalidado apos troca de credencial", () => {

    const user = fixture();

    const token = decode(issueSession(user).token);

    user.authVersion++;

    assert.equal(sessionAllowed(user, token), false);
});

test("Alteracao de perfil invalida sessao antiga", () => {

    const user = fixture();

    const token = decode(issueSession(user).token);

    user.role = "owner";

    assert.equal(sessionAllowed(user, token), false);
});

test("Token de cliente nao acessa management", () => {

    const user = fixture();

    const token = decode(issueSession(user).token);

    token.type = "customer";

    assert.equal(sessionAllowed(user, token), false);
});

test("Primeiro acesso recebe token restrito", () => {

    const user = temporaryFixture();

    const result = issueSession(user);

    const token = decode(result.token);

    assert.equal(result.mustChangePassword, true);

    assert.equal(

        token.type,

        "management_password_change"
    );

    assert.equal(

        sessionAllowed(user, token, "management"),

        false
    );

    assert.equal(

        sessionAllowed(user, token, "password_change"),

        true
    );

    assert.ok(token.exp - token.iat <= 600);
});

test("Conta pendente nao aceita token administrativo anterior", () => {

    const user = fixture();

    const token = decode(issueSession(user).token);

    user.mustChangePassword = true;

    assert.equal(sessionAllowed(user, token), false);
});

test("Senha temporaria expirada bloqueia login", () => {

    const user = temporaryFixture();

    user.temporaryPasswordExpiresAt =
        new Date(Date.now() - 1000);

    assert.equal(

        temporaryPasswordValid(user),

        false
    );

    assert.throws(

        () => issueSession(user),

        /TEMPORARY_PASSWORD_EXPIRED/
    );
});

test("Token restrito nao funciona apos troca de senha", () => {

    const user = temporaryFixture();

    const token = decode(issueSession(user).token);

    user.mustChangePassword = false;

    user.authVersion++;

    assert.equal(

        sessionAllowed(user, token, "password_change"),

        false
    );
});

test("Token de outro usuario nao pode ser reutilizado", () => {

    const user = fixture();

    const token = decode(issueSession(user).token);

    user._id = "999999999999999999999999";

    assert.equal(sessionAllowed(user, token), false);
});

test("Serializacao nao expoe credenciais ou versao interna", () => {

    const user = {

        ...temporaryFixture(),

        password: "hash-restrito"
    };

    const result = serializeUser(user);

    for (const field of [

        "password",

        "authVersion",

        "temporaryPasswordExpiresAt",

        "temporaryPasswordIssuedAt"

    ]) {

        assert.equal(

            Object.hasOwn(result, field),

            false
        );
    }
});

test("Middleware HTTP impede acesso com token restrito", async () => {

    const express = require("express");

    const {

        createManagementAuth

    } = require("../middlewares/auth");

    const user = temporaryFixture();

    const result = issueSession(user);

    const userModel = {

        findById() {

            return {

                async select() {

                    return user;
                }
            };
        }
    };

    const app = express();

    app.get(

        "/private",

        createManagementAuth({ userModel }),

        (req, res) => res.send({ allowed: true })
    );

    app.get(

        "/change",

        createManagementAuth({

            userModel,

            purpose: "password_change"
        }),

        (req, res) => res.send({ allowed: true })
    );

    const server = app.listen(0, "127.0.0.1");

    try {

        if (!server.listening) {

            await new Promise(resolve =>

                server.once("listening", resolve)
            );
        }

        const url =

            "http://127.0.0.1:" +

            server.address().port;

        const headers = {

            Authorization: "Bearer " + result.token
        };

        const blocked = await fetch(

            url + "/private",

            { headers }
        );

        assert.equal(blocked.status, 403);

        const allowed = await fetch(

            url + "/change",

            { headers }
        );

        assert.equal(allowed.status, 200);

        user.active = false;

        const disabled = await fetch(

            url + "/change",

            { headers }
        );

        assert.equal(disabled.status, 403);

    } finally {

        await new Promise(resolve =>

            server.close(resolve)
        );
    }
});


const {
    socketSessionAllowed
} = require("../services/auth/managementSession");

function socketFixture(user) {

    return {

        userId: String(user._id),

        role: user.role,

        authVersion: user.authVersion ?? 0,

        tokenExpiresAt: Date.now() + 3600000,

        storeIds: [String(user.store)]
    };
}

test("WebSocket regular permanece autorizado", () => {

    const user = fixture();

    assert.equal(
        socketSessionAllowed(user, socketFixture(user)),
        true
    );
});

test("Desativacao revoga WebSocket", () => {

    const user = fixture();

    const session = socketFixture(user);

    user.active = false;

    assert.equal(
        socketSessionAllowed(user, session),
        false
    );
});

test("Redefinicao de senha revoga WebSocket antigo", () => {

    const user = fixture();

    const session = socketFixture(user);

    user.authVersion++;

    assert.equal(
        socketSessionAllowed(user, session),
        false
    );
});

test("Alteracao de unidade revoga WebSocket", () => {

    const user = fixture();

    const session = socketFixture(user);

    user.store = "999999999999999999999999";

    assert.equal(
        socketSessionAllowed(user, session),
        false
    );
});

test("Solicitacao de recuperacao nao revoga sessao atual", () => {

    const user = fixture();

    const session = socketFixture(user);

    user.passwordRecovery = {
        status: "sent"
    };

    assert.equal(
        socketSessionAllowed(user, session),
        true
    );
});

test("Usuario removido nao mantem WebSocket", () => {

    assert.equal(
        socketSessionAllowed(null, socketFixture(fixture())),
        false
    );
});

test("Convite expirado possui identificacao segura", () => {

    const user = temporaryFixture();

    user.invitationStatus = "sent";

    user.temporaryPasswordExpiresAt =
        new Date(Date.now() - 1000);

    const result = serializeUser(user);

    assert.equal(result.temporaryPasswordExpired, true);

    assert.equal(
        Object.hasOwn(result, "temporaryPasswordExpiresAt"),
        false
    );
});

test("Limite de tentativas possui identificacao segura", () => {

    const user = temporaryFixture();

    user.temporaryPasswordAttempts = 5;

    const result = serializeUser(user);

    assert.equal(result.temporaryPasswordBlocked, true);

    assert.equal(
        Object.hasOwn(result, "temporaryPasswordAttempts"),
        false
    );
});

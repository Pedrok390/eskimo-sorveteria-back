"use strict";

const test = require("node:test");

const assert = require("node:assert/strict");

const jwt = require("jsonwebtoken");

const {

    SESSION_SECONDS,

    TOKEN_ISSUER,

    TOKEN_AUDIENCE,

    createCustomerSessionService

} = require("../services/customerSession");

const {

    createCustomerAuth

} = require("../middlewares/customerAuth");

// =====================================
// MODELO SIMULADO
// =====================================

function fixture() {

    let timestamp =
        Date.parse("2026-01-01T12:00:00Z");

    const documents =
        new Map();

    const customer = {

        _id:
            "aaaaaaaaaaaaaaaaaaaaaaaa",

        active: true
    };

    const secret =
        "chave-exclusiva-de-teste-auth-3";

    const CustomerSession = {

        async create(document) {

            if (
                documents.has(document._id)
            ) {

                throw new Error(
                    "Sessao duplicada."
                );
            }

            documents.set(

                document._id,

                structuredClone(document)
            );

            return document;
        },

        async findOne(filter) {

            const document =
                documents.get(filter._id);

            if (

                !document ||

                document.customer !==
                    filter.customer ||

                document.revokedAt !== null ||

                document.expiresAt <=
                    filter.expiresAt.$gt

            ) {

                return null;
            }

            return structuredClone(
                document
            );
        },

        async updateOne(filter, update) {

            const document =
                documents.get(filter._id);

            if (

                !document ||

                document.customer !==
                    filter.customer ||

                document.revokedAt !== null

            ) {

                return {

                    modifiedCount: 0
                };
            }

            Object.assign(

                document,

                update.$set
            );

            return {

                modifiedCount: 1
            };
        }
    };

    const service =
        createCustomerSessionService({

            CustomerSession,

            secret,

            now: () => timestamp
        });

    return {

        customer,

        secret,

        service,

        CustomerSession,

        documents,

        now: () => timestamp,

        advance(milliseconds) {

            timestamp += milliseconds;
        }
    };
}

// =====================================
// EMISSAO E VALIDACAO
// =====================================

test("Token possui finalidade de cliente", async () => {

    const f = fixture();

    const token =
        await f.service.issue(f.customer);

    const payload =
        f.service.verifyToken(token);

    assert.equal(
        payload.type,
        "customer"
    );

    assert.equal(
        payload.aud,
        TOKEN_AUDIENCE
    );

    assert.equal(
        payload.iss,
        TOKEN_ISSUER
    );

    assert.equal(
        payload.version,
        2
    );

    assert.equal(
        payload.exp - payload.iat,
        SESSION_SECONDS
    );

    assert.equal(
        f.documents.size,
        1
    );
});

test("Token valido autentica sessao registrada", async () => {

    const f = fixture();

    const token =
        await f.service.issue(f.customer);

    const identity =
        await f.service.authenticate(token);

    assert.equal(

        identity.customerId,

        f.customer._id
    );

    assert.ok(
        identity.sessionId
    );
});

test("Sessoes do mesmo cliente possuem IDs diferentes", async () => {

    const f = fixture();

    const first =
        await f.service.issue(f.customer);

    const second =
        await f.service.issue(f.customer);

    assert.notEqual(

        f.service.verifyToken(first).jti,

        f.service.verifyToken(second).jti
    );

    assert.equal(
        f.documents.size,
        2
    );
});

test("Conta desativada nao recebe sessao", async () => {

    const f = fixture();

    f.customer.active = false;

    await assert.rejects(

        () => f.service.issue(f.customer)
    );

    assert.equal(
        f.documents.size,
        0
    );
});

test("Falha ao registrar sessao nao retorna token", async () => {

    const f = fixture();

    f.CustomerSession.create =
        async () => {

            throw new Error(
                "Falha simulada no banco"
            );
        };

    await assert.rejects(

        () => f.service.issue(f.customer)
    );
});

test("Token expirado rejeitado", async () => {

    const f = fixture();

    const token =
        await f.service.issue(f.customer);

    f.advance(
        SESSION_SECONDS * 1000
    );

    assert.equal(

        await f.service.authenticate(token),

        null
    );
});

test("Sessao ausente no banco rejeitada", async () => {

    const f = fixture();

    const token =
        await f.service.issue(f.customer);

    f.documents.clear();

    assert.equal(

        await f.service.authenticate(token),

        null
    );
});

test("Token adulterado rejeitado", async () => {

    const f = fixture();

    const token =
        await f.service.issue(f.customer);

    const parts =
        token.split(".");

    parts[2] =

        (parts[2][0] === "A" ? "B" : "A") +

        parts[2].slice(1);

    assert.equal(

        await f.service.authenticate(
            parts.join(".")
        ),

        null
    );
});

test("Token antigo sem sessao rejeitado", async () => {

    const f = fixture();

    const token = jwt.sign(

        {

            _id: f.customer._id,

            type: "customer",

            iat:
                Math.floor(f.now() / 1000)
        },

        f.secret,

        {

            expiresIn: "7d"
        }
    );

    assert.equal(

        await f.service.authenticate(token),

        null
    );
});

test("Token de funcionario nao autentica cliente", async () => {

    const f = fixture();

    const token = jwt.sign(

        {

            _id: f.customer._id,

            role: "owner",

            iat:
                Math.floor(f.now() / 1000)
        },

        f.secret,

        {

            expiresIn: "7d"
        }
    );

    assert.equal(

        await f.service.authenticate(token),

        null
    );
});

test("Algoritmo JWT diferente rejeitado", async () => {

    const f = fixture();

    const valid =
        await f.service.issue(f.customer);

    const payload =
        jwt.decode(valid);

    const token = jwt.sign(

        payload,

        f.secret,

        {

            algorithm: "HS384"
        }
    );

    assert.equal(

        await f.service.authenticate(token),

        null
    );
});

// =====================================
// REVOGACAO
// =====================================

test("Logout invalida token no servidor", async () => {

    const f = fixture();

    const token =
        await f.service.issue(f.customer);

    const identity =
        await f.service.authenticate(token);

    await f.service.revoke(identity);

    assert.equal(

        await f.service.authenticate(token),

        null
    );
});

test("Logout de um dispositivo preserva outro", async () => {

    const f = fixture();

    const first =
        await f.service.issue(f.customer);

    const second =
        await f.service.issue(f.customer);

    const identity =
        await f.service.authenticate(first);

    await f.service.revoke(identity);

    assert.equal(

        await f.service.authenticate(first),

        null
    );

    assert.ok(

        await f.service.authenticate(second)
    );
});

test("Revogacao nao afeta sessao de outro cliente", async () => {

    const f = fixture();

    const token =
        await f.service.issue(f.customer);

    const identity =
        await f.service.authenticate(token);

    await f.service.revoke({

        sessionId:
            identity.sessionId,

        customerId:
            "bbbbbbbbbbbbbbbbbbbbbbbb"
    });

    assert.ok(

        await f.service.authenticate(token)
    );
});

test("Sessao revogada nao e reativada", async () => {

    const f = fixture();

    const token =
        await f.service.issue(f.customer);

    const identity =
        await f.service.authenticate(token);

    await f.service.revoke(identity);

    await f.service.revoke(identity);

    assert.equal(

        await f.service.authenticate(token),

        null
    );
});

// =====================================
// MIDDLEWARE
// =====================================

function createResponse() {

    return {

        statusCode: 200,

        headers: {},

        body: null,

        setHeader(name, value) {

            this.headers[name] = value;
        },

        status(code) {

            this.statusCode = code;

            return this;
        },

        send(body) {

            this.body = body;

            return this;
        }
    };
}

function middlewareFixture(f) {

    return createCustomerAuth({

        Client: {

            async findById(id) {

                return id === f.customer._id

                    ? f.customer

                    : null;
            }
        },

        getService:
            () => f.service
    });
}

test("Middleware preserva req.client", async () => {

    const f = fixture();

    const token =
        await f.service.issue(f.customer);

    const middleware =
        middlewareFixture(f);

    const req = {

        headers: {

            authorization:
                "Bearer " + token
        }
    };

    const res = createResponse();

    let nextCalls = 0;

    await middleware(

        req,

        res,

        () => nextCalls++
    );

    assert.equal(
        nextCalls,
        1
    );

    assert.equal(
        req.client,
        f.customer
    );

    assert.equal(

        req.customerSession.customerId,

        f.customer._id
    );

    assert.equal(

        res.headers["Cache-Control"],

        "no-store"
    );
});

test("Middleware bloqueia sessao revogada", async () => {

    const f = fixture();

    const token =
        await f.service.issue(f.customer);

    await f.service.revoke(

        await f.service.authenticate(token)
    );

    const middleware =
        middlewareFixture(f);

    const res = createResponse();

    await middleware(

        {

            headers: {

                authorization:
                    "Bearer " + token
            }
        },

        res,

        () => assert.fail(
            "Acesso indevido."
        )
    );

    assert.equal(
        res.statusCode,
        401
    );
});

test("Middleware bloqueia conta desativada", async () => {

    const f = fixture();

    const token =
        await f.service.issue(f.customer);

    f.customer.active = false;

    const res = createResponse();

    await middlewareFixture(f)(

        {

            headers: {

                authorization:
                    "Bearer " + token
            }
        },

        res,

        () => assert.fail(
            "Acesso indevido."
        )
    );

    assert.equal(
        res.statusCode,
        403
    );
});

test("Middleware rejeita autorizacao ausente", async () => {

    const f = fixture();

    const res = createResponse();

    await middlewareFixture(f)(

        {
            headers: {}
        },

        res,

        () => assert.fail(
            "Acesso indevido."
        )
    );

    assert.equal(
        res.statusCode,
        401
    );
});

test("Falha do banco nao libera acesso", async () => {

    const f = fixture();

    const token =
        await f.service.issue(f.customer);

    f.CustomerSession.findOne =
        async () => {

            throw new Error(
                "Falha interna simulada"
            );
        };

    const res = createResponse();

    await middlewareFixture(f)(

        {

            headers: {

                authorization:
                    "Bearer " + token
            }
        },

        res,

        () => assert.fail(
            "Acesso indevido."
        )
    );

    assert.equal(
        res.statusCode,
        503
    );

    assert.equal(

        res.body.code,

        "CUSTOMER_AUTH_UNAVAILABLE"
    );
});

// =====================================
// INDICES DO MODELO
// =====================================

test("Modelo de sessao declara indice TTL", () => {

    const CustomerSession =
        require("../models/customerSession");

    const indexes =
        CustomerSession.schema.indexes();

    assert.ok(

        indexes.some(

            ([fields, options]) =>

                fields.expiresAt === 1 &&

                options.expireAfterSeconds === 0
        )
    );
});


test("Troca de senha invalida todas as sessoes anteriores", async () => {

    const f = fixture();

    f.customer.passwordVersion = 0;

    const first =
        await f.service.issue(f.customer);

    const second =
        await f.service.issue(f.customer);

    f.customer.passwordVersion = 1;

    for (const token of [first, second]) {

        const res = createResponse();

        await middlewareFixture(f)(

            {
                headers: {
                    authorization: "Bearer " + token
                }
            },

            res,

            () => assert.fail("Sessao antiga liberada.")
        );

        assert.equal(res.statusCode, 401);
    }

    const newToken =
        await f.service.issue(f.customer);

    let nextCalls = 0;

    await middlewareFixture(f)(

        {
            headers: {
                authorization: "Bearer " + newToken
            }
        },

        createResponse(),

        () => nextCalls++
    );

    assert.equal(nextCalls, 1);
});

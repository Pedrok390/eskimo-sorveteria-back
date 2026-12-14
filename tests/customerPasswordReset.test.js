"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {

    hashGrant,

    GRANT_SECONDS,

    createCustomerPasswordResetService

} = require("../services/customerPasswordReset");

function fixture() {

    let timestamp = Date.now();

    let consumed = false;

    let notifications = 0;

    const grants = new Map();

    const updates = [];

    const customer = {

        _id: "aaaaaaaaaaaaaaaaaaaaaaaa",

        email: "cliente@example.test",

        active: true,

        passwordVersion: 0
    };

    function match(filter) {

        const grant = grants.get(filter._id);

        if (

            !grant ||

            grant.customer !== filter.customer ||

            grant.passwordVersion !== filter.passwordVersion ||

            grant.expiresAt <= filter.expiresAt.$gt

        ) {

            return null;
        }

        return grant;
    }

    const service =
        createCustomerPasswordResetService({

            Client: {

                async findOne(filter) {

                    return customer.active &&

                        filter.email === customer.email

                        ? { ...customer }

                        : null;
                },

                async updateOne(filter, update) {

                    const expected = filter.$or

                        ? 0

                        : filter.passwordVersion;

                    if (

                        !customer.active ||

                        customer.passwordVersion !== expected

                    ) {

                        return { modifiedCount: 0 };
                    }

                    updates.push(update);

                    customer.passwordVersion++;

                    return { modifiedCount: 1 };
                }
            },

            codes: {

                async issue() {

                    return { status: 200 };
                },

                async verify(client, code) {

                    if (consumed || code !== "123456") {

                        return {

                            status: 401,

                            message: "Codigo invalido."
                        };
                    }

                    consumed = true;

                    return {

                        status: 200,

                        verified: true
                    };
                }
            },

            ResetGrant: {

                async create(grant) {

                    grants.set(grant._id, grant);

                    return grant;
                },

                async findOne(filter) {

                    return match(filter);
                },

                async findOneAndDelete(filter) {

                    const grant = match(filter);

                    if (grant) {

                        grants.delete(grant._id);
                    }

                    return grant;
                }
            },

            hashPassword:

                async password => "hash:" + password,

            notifyPasswordChanged:

                async () => notifications++,

            now: () => timestamp
        });

    const data = {

        email: customer.email,

        password: "NovaSenha123",

        confirmation: "NovaSenha123"
    };

    async function verify(code = "123456") {

        return service.verify({

            email: customer.email,

            code
        });
    }

    async function authorize() {

        const result = await verify();

        assert.equal(result.status, 200);

        return {

            ...data,

            resetToken: result.resetToken
        };
    }

    return {

        customer,

        service,

        data,

        grants,

        updates,

        verify,

        authorize,

        notifications: () => notifications,

        advance(ms) {

            timestamp += ms;
        }
    };
}

test("Solicitacao nao revela existencia da conta", async () => {

    const f = fixture();

    assert.deepEqual(

        await f.service.request(f.customer.email),

        await f.service.request("unknown@example.test")
    );
});

test("Codigo incorreto nao cria autorizacao", async () => {

    const f = fixture();

    const result = await f.verify("000000");

    assert.equal(result.status, 401);

    assert.equal(f.grants.size, 0);
});

test("Codigo correto cria autorizacao exclusiva", async () => {

    const f = fixture();

    const result = await f.verify();

    assert.equal(result.status, 200);

    assert.match(result.resetToken, /^[a-f0-9]{64}$/);

    assert.equal(result.expiresInSeconds, GRANT_SECONDS);

    assert.equal(result.token, undefined);

    assert.equal(f.updates.length, 0);
});

test("Autorizacao armazenada somente como hash", async () => {

    const f = fixture();

    const result = await f.verify();

    assert.ok(f.grants.has(hashGrant(result.resetToken)));

    assert.ok(!f.grants.has(result.resetToken));
});

test("Codigo confirmado nao pode ser reutilizado", async () => {

    const f = fixture();

    await f.verify();

    assert.equal((await f.verify()).status, 401);
});

test("Codigo de seis digitos nao substitui autorizacao", async () => {

    const f = fixture();

    const result = await f.service.reset({

        ...f.data,

        code: "123456"
    });

    assert.equal(result.status, 401);

    assert.equal(f.updates.length, 0);
});

test("Senha curta nao consome autorizacao", async () => {

    const f = fixture();

    const data = await f.authorize();

    const result = await f.service.reset({

        ...data,

        password: "123",

        confirmation: "123"
    });

    assert.equal(result.status, 400);

    assert.equal(f.grants.size, 1);
});

test("Confirmacao incorreta nao consome autorizacao", async () => {

    const f = fixture();

    const data = await f.authorize();

    const result = await f.service.reset({

        ...data,

        confirmation: "OutraSenha"
    });

    assert.equal(result.status, 400);

    assert.equal(f.grants.size, 1);
});

test("Autorizacao invalida nao altera senha", async () => {

    const f = fixture();

    const result = await f.service.reset({

        ...f.data,

        resetToken: "a".repeat(64)
    });

    assert.equal(result.status, 401);

    assert.equal(f.updates.length, 0);
});

test("Autorizacao expirada nao altera senha", async () => {

    const f = fixture();

    const data = await f.authorize();

    f.advance(GRANT_SECONDS * 1000);

    assert.equal(

        (await f.service.reset(data)).status,

        401
    );
});

test("Autorizacao nao pertence a outro email", async () => {

    const f = fixture();

    const data = await f.authorize();

    assert.equal(

        (await f.service.reset({

            ...data,

            email: "outro@example.test"

        })).status,

        401
    );
});

test("Mudanca de versao invalida autorizacao anterior", async () => {

    const f = fixture();

    const data = await f.authorize();

    f.customer.passwordVersion++;

    assert.equal(

        (await f.service.reset(data)).status,

        401
    );
});

test("Conta desativada nao confirma codigo", async () => {

    const f = fixture();

    f.customer.active = false;

    assert.equal((await f.verify()).status, 401);
});

test("Conta desativada nao redefine senha", async () => {

    const f = fixture();

    const data = await f.authorize();

    f.customer.active = false;

    assert.equal(

        (await f.service.reset(data)).status,

        401
    );
});

test("Senha e versao sao alteradas atomicamente", async () => {

    const f = fixture();

    const data = await f.authorize();

    const result = await f.service.reset(data);

    assert.equal(result.status, 200);

    assert.equal(

        f.updates[0].$set.password,

        "hash:NovaSenha123"
    );

    assert.equal(

        f.updates[0].$inc.passwordVersion,

        1
    );

    assert.equal(f.customer.passwordVersion, 1);
});

test("Redefinicao nao autentica automaticamente", async () => {

    const f = fixture();

    const data = await f.authorize();

    const result = await f.service.reset(data);

    assert.equal(result.status, 200);

    assert.equal(result.token, undefined);

    assert.equal(result.jwt, undefined);
});

test("Autorizacao consumida nao pode ser reutilizada", async () => {

    const f = fixture();

    const data = await f.authorize();

    assert.equal(

        (await f.service.reset(data)).status,

        200
    );

    assert.equal(

        (await f.service.reset(data)).status,

        401
    );
});

test("Redefinicoes simultaneas permitem apenas um consumo", async () => {

    const f = fixture();

    const data = await f.authorize();

    const results = await Promise.all([

        f.service.reset(data),

        f.service.reset(data)
    ]);

    assert.equal(

        results.filter(item => item.status === 200).length,

        1
    );

    assert.equal(f.updates.length, 1);
});

test("Alteracao envia notificacao de seguranca", async () => {

    const f = fixture();

    await f.service.reset(await f.authorize());

    assert.equal(f.notifications(), 1);
});

test("Colecoes de autenticacao permanecem independentes", () => {

    const LoginCode =
        require("../models/loginCode");

    const ResetCode =
        require("../models/customerPasswordResetCode");

    const ResetGrant =
        require("../models/customerPasswordResetGrant");

    assert.equal(

        new Set([

            LoginCode.collection.name,

            ResetCode.collection.name,

            ResetGrant.collection.name

        ]).size,

        3
    );
});

test("Autorizacao possui indice TTL", () => {

    const ResetGrant =
        require("../models/customerPasswordResetGrant");

    assert.ok(

        ResetGrant.schema.indexes().some(

            ([fields, options]) =>

                fields.expiresAt === 1 &&

                options.expireAfterSeconds === 0
        )
    );
});

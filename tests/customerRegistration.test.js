"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {

    GRANT_SECONDS,

    hashGrant,

    registrationIdentity,

    deriveRegistrationSecret,

    createCustomerRegistrationService

} = require("../services/customerRegistration");

function fixture() {

    let timestamp = Date.now();

    const customers = new Map();

    const grants = new Map();

    const issued = new Set();

    const consumed = new Set();

    const data = {

        name: "Cliente Teste",

        email: "cadastro@example.test",

        password: "SenhaTeste123",

        phone: "21999999999"
    };

    function match(filter) {

        const grant = grants.get(filter._id);

        if (

            !grant ||

            grant.email !== filter.email ||

            grant.expiresAt <= filter.expiresAt.$gt

        ) {

            return null;
        }

        return grant;
    }

    const service =
        createCustomerRegistrationService({

            Client: {

                async exists({ email }) {

                    return customers.has(email);
                },

                async create(customer) {

                    if (customers.has(customer.email)) {

                        const error = new Error(
                            "Duplicidade"
                        );

                        error.code = 11000;

                        throw error;
                    }

                    const record = {

                        ...customer,

                        _id: "cliente-teste"
                    };

                    customers.set(

                        customer.email,

                        record
                    );

                    return record;
                }
            },

            codes: {

                async issue(customer) {

                    issued.add(customer.email);

                    consumed.delete(customer.email);

                    return {

                        status: 200,

                        expiresInSeconds: 300,

                        resendAfterSeconds: 60
                    };
                },

                async verify(customer, code) {

                    if (

                        !issued.has(customer.email) ||

                        consumed.has(customer.email) ||

                        code !== "123456"

                    ) {

                        return {

                            status: 401,

                            verified: false
                        };
                    }

                    consumed.add(customer.email);

                    return {

                        status: 200,

                        verified: true
                    };
                }
            },

            RegistrationGrant: {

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

            now: () => timestamp
        });

    async function authorize() {

        await service.request(data.email);

        const result = await service.verify({

            email: data.email,

            code: "123456"
        });

        assert.equal(result.status, 200);

        return {

            ...data,

            registrationToken: result.registrationToken
        };
    }

    return {

        service,

        customers,

        grants,

        data,

        authorize,

        advance(ms) {

            timestamp += ms;
        }
    };
}

test("Identidade de cadastro e deterministica", () => {

    const first =
        registrationIdentity("a@example.test");

    const second =
        registrationIdentity("a@example.test");

    assert.equal(first._id, second._id);

    assert.match(first._id, /^[a-f0-9]{24}$/);
});

test("Identidades de emails diferentes sao isoladas", () => {

    assert.notEqual(

        registrationIdentity("a@example.test")._id,

        registrationIdentity("b@example.test")._id
    );
});

test("Segredo de cadastro possui dominio independente", () => {

    assert.notEqual(

        deriveRegistrationSecret("segredo-teste"),

        "segredo-teste"
    );

    assert.notEqual(

        deriveRegistrationSecret("segredo-a"),

        deriveRegistrationSecret("segredo-b")
    );
});

test("Ausencia de segredo rejeitada", () => {

    assert.throws(

        () => deriveRegistrationSecret("")
    );
});

test("Solicitacao de codigo nao cria cliente", async () => {

    const f = fixture();

    const result =
        await f.service.request(f.data.email);

    assert.equal(result.status, 200);

    assert.equal(f.customers.size, 0);

    assert.equal(f.grants.size, 0);
});

test("Conta existente nao inicia novo cadastro", async () => {

    const f = fixture();

    f.customers.set(f.data.email, {

        email: f.data.email
    });

    assert.equal(

        (await f.service.request(f.data.email)).status,

        409
    );
});

test("Codigo incorreto nao gera autorizacao", async () => {

    const f = fixture();

    await f.service.request(f.data.email);

    const result = await f.service.verify({

        email: f.data.email,

        code: "000000"
    });

    assert.equal(result.status, 401);

    assert.equal(f.grants.size, 0);
});

test("Codigo de outro email nao gera autorizacao", async () => {

    const f = fixture();

    await f.service.request(f.data.email);

    const result = await f.service.verify({

        email: "outro@example.test",

        code: "123456"
    });

    assert.equal(result.status, 401);
});

test("Confirmacao gera autorizacao sem criar cliente", async () => {

    const f = fixture();

    await f.authorize();

    assert.equal(f.grants.size, 1);

    assert.equal(f.customers.size, 0);
});

test("Autorizacao e armazenada somente como hash", async () => {

    const f = fixture();

    const data = await f.authorize();

    assert.ok(

        f.grants.has(
            hashGrant(data.registrationToken)
        )
    );

    assert.ok(

        !f.grants.has(data.registrationToken)
    );
});

test("Codigo confirmado nao pode ser reutilizado", async () => {

    const f = fixture();

    await f.authorize();

    const result = await f.service.verify({

        email: f.data.email,

        code: "123456"
    });

    assert.equal(result.status, 401);
});

test("Cadastro direto sem confirmacao bloqueado", async () => {

    const f = fixture();

    const result =
        await f.service.register(f.data);

    assert.equal(result.status, 401);

    assert.equal(f.customers.size, 0);
});

test("Codigo de seis digitos nao substitui autorizacao", async () => {

    const f = fixture();

    const result = await f.service.register({

        ...f.data,

        registrationToken: "123456"
    });

    assert.equal(result.status, 401);
});

test("Autorizacao inexistente rejeitada", async () => {

    const f = fixture();

    const result = await f.service.register({

        ...f.data,

        registrationToken: "a".repeat(64)
    });

    assert.equal(result.status, 401);
});

test("Autorizacao nao pode cadastrar outro email", async () => {

    const f = fixture();

    const data = await f.authorize();

    const result = await f.service.register({

        ...data,

        email: "outro@example.test"
    });

    assert.equal(result.status, 401);

    assert.equal(f.customers.size, 0);

    assert.equal(f.grants.size, 1);
});

test("Autorizacao expirada rejeitada", async () => {

    const f = fixture();

    const data = await f.authorize();

    f.advance(GRANT_SECONDS * 1000);

    assert.equal(

        (await f.service.register(data)).status,

        401
    );
});

test("Cadastro confirmado cria cliente", async () => {

    const f = fixture();

    const result = await f.service.register(

        await f.authorize()
    );

    assert.equal(result.status, 201);

    assert.equal(f.customers.size, 1);
});

test("Cadastro registra titularidade verificada", async () => {

    const f = fixture();

    await f.service.register(await f.authorize());

    const customer =
        f.customers.get(f.data.email);

    assert.ok(

        customer.emailVerifiedAt instanceof Date
    );
});

test("Senha de cadastro armazenada como hash", async () => {

    const f = fixture();

    await f.service.register(await f.authorize());

    assert.equal(

        f.customers.get(f.data.email).password,

        "hash:" + f.data.password
    );
});

test("Cadastro nao retorna senha ou JWT", async () => {

    const f = fixture();

    const result = await f.service.register(

        await f.authorize()
    );

    assert.equal(result.password, undefined);

    assert.equal(result.token, undefined);

    assert.equal(result.jwt, undefined);

    assert.equal(result.registrationToken, undefined);
});

test("Autorizacao consumida nao pode ser reutilizada", async () => {

    const f = fixture();

    const data = await f.authorize();

    assert.equal(

        (await f.service.register(data)).status,

        201
    );

    assert.equal(

        (await f.service.register(data)).status,

        401
    );
});

test("Cadastros simultaneos permitem um unico consumo", async () => {

    const f = fixture();

    const data = await f.authorize();

    const results = await Promise.all([

        f.service.register(data),

        f.service.register(data)
    ]);

    assert.equal(

        results.filter(item => item.status === 201).length,

        1
    );

    assert.equal(f.customers.size, 1);
});

test("Cliente existente nao pode ser sobrescrito", async () => {

    const f = fixture();

    const data = await f.authorize();

    const original = {

        email: data.email,

        name: "Cliente original",

        password: "hash-original"
    };

    f.customers.set(data.email, original);

    assert.equal(

        (await f.service.register(data)).status,

        409
    );

    assert.deepEqual(

        f.customers.get(data.email),

        original
    );
});

test("Colecoes de codigos sao independentes", () => {

    const models = [

        require("../models/loginCode"),

        require("../models/customerPasswordResetCode"),

        require("../models/customerRegistrationCode")
    ];

    assert.equal(

        new Set(

            models.map(model => model.collection.name)

        ).size,

        3
    );
});

test("Codigo de cadastro possui indice TTL", () => {

    const Model =
        require("../models/customerRegistrationCode");

    assert.ok(

        Model.schema.indexes().some(

            ([fields, options]) =>

                fields.expiresAt === 1 &&

                options.expireAfterSeconds === 0
        )
    );
});

test("Autorizacao de cadastro possui indice TTL", () => {

    const Model =
        require("../models/customerRegistrationGrant");

    assert.ok(

        Model.schema.indexes().some(

            ([fields, options]) =>

                fields.expiresAt === 1 &&

                options.expireAfterSeconds === 0
        )
    );
});

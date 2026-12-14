"use strict";

const test = require("node:test");

const assert = require("node:assert/strict");

const {

    CODE_VALIDITY_MS,

    RESEND_INTERVAL_MS,

    MAX_ATTEMPTS,

    generateCode,

    hashLoginCode,

    hashesMatch,

    createCustomerLoginCodeService

} = require("../services/customerLoginCode");

// =====================================
// BANCO SIMULADO
// =====================================

function matches(document, filter) {

    if (!document) {

        return false;
    }

    return Object.entries(filter).every(
        ([key, expected]) => {

            if (key === "$or") {

                return expected.some(
                    condition =>
                        matches(document, condition)
                );
            }

            const actual = document[key];

            if (
                expected &&
                typeof expected === "object" &&
                !(expected instanceof Date)
            ) {

                return Object.entries(expected)
                    .every(([operator, value]) => {

                        switch (operator) {

                            case "$gt":

                                return actual > value;

                            case "$lt":

                                return actual < value;

                            case "$lte":

                                return actual <= value;

                            case "$exists":

                                return (
                                    actual !== undefined
                                ) === value;

                            default:

                                throw new Error(
                                    "Operador nao suportado: " +
                                    operator
                                );
                        }
                    });
            }

            return actual === expected;
        }
    );
}

function createFakeModel() {

    const documents = new Map();

    function applyUpdate(document, update) {

        for (const [key, value] of Object.entries(
            update.$set || {}
        )) {

            document[key] = value;
        }

        for (const [key, value] of Object.entries(
            update.$inc || {}
        )) {

            document[key] =
                (document[key] || 0) + value;
        }

        for (const key of Object.keys(
            update.$unset || {}
        )) {

            delete document[key];
        }

        return document;
    }

    const Model = {

        async findOne(filter) {

            const document =
                documents.get(filter._id);

            return matches(document, filter)

                ? structuredClone(document)

                : null;
        },

        async findOneAndUpdate(
            filter,
            update,
            options = {}
        ) {

            let document =
                documents.get(filter._id);

            if (!matches(document, filter)) {

                if (!options.upsert) {

                    return null;
                }

                if (document) {

                    const error =
                        new Error("Duplicate key");

                    error.code = 11000;

                    error.keyPattern = {
                        _id: 1
                    };

                    throw error;
                }

                document = {

                    _id: filter._id,

                    customer: filter.customer,

                    type: filter.type
                };
            }

            applyUpdate(document, update);

            documents.set(
                document._id,
                document
            );

            return structuredClone(document);
        },

        async updateOne(filter, update) {

            const document =
                documents.get(filter._id);

            if (!matches(document, filter)) {

                return {
                    modifiedCount: 0
                };
            }

            applyUpdate(document, update);

            return {
                modifiedCount: 1
            };
        }
    };

    return {

        Model,

        documents
    };
}

// =====================================
// AMBIENTE ISOLADO
// =====================================

function fixture(delivery) {

    let time =
        new Date("2026-01-01T12:00:00Z")
            .getTime();

    let sequence = 0;

    let code = "123456";

    const sent = [];

    const customer = {

        _id: "customer-1",

        email: "cliente@example.test",

        active: true
    };

    const {
        Model,
        documents
    } = createFakeModel();

    const service =
        createCustomerLoginCodeService({

            LoginCode: Model,

            secret: "chave-exclusiva-de-teste",

            now: () => time,

            makeCode: () => code,

            makeIssueId: () =>
                "issue-" + (++sequence),

            async deliver(payload) {

                sent.push(payload);

                if (delivery) {

                    await delivery(payload);
                }
            }
        });

    return {

        customer,

        service,

        Model,

        documents,

        sent,

        advance(milliseconds) {

            time += milliseconds;
        },

        changeCode(value) {

            code = value;
        }
    };
}

// =====================================
// TESTES
// =====================================

test("Codigo possui seis digitos", () => {

    assert.match(
        generateCode(),
        /^\d{6}$/
    );
});

test("Hash possui formato SHA-256", () => {

    const hash = hashLoginCode({

        customerId: "customer-1",

        issueId: "issue-1",

        code: "123456",

        secret: "test-secret"
    });

    assert.match(
        hash,
        /^[a-f0-9]{64}$/
    );
});

test("Hash depende da chave secreta", () => {

    const input = {

        customerId: "customer-1",

        issueId: "issue-1",

        code: "123456"
    };

    assert.notEqual(

        hashLoginCode({
            ...input,
            secret: "first"
        }),

        hashLoginCode({
            ...input,
            secret: "second"
        })
    );
});

test("Hash vinculado ao cliente e a emissao", () => {

    const input = {

        customerId: "customer-1",

        issueId: "issue-1",

        code: "123456",

        secret: "secret"
    };

    const original = hashLoginCode(input);

    assert.notEqual(

        original,

        hashLoginCode({

            ...input,

            customerId: "customer-2"
        })
    );

    assert.notEqual(

        original,

        hashLoginCode({

            ...input,

            issueId: "issue-2"
        })
    );
});

test("Ausencia de chave secreta rejeitada", () => {

    assert.throws(() => {

        createCustomerLoginCodeService({

            LoginCode: {},

            secret: "",

            deliver: async () => {}
        });
    });
});

test("Comparacao de hashes invalidos rejeitada", () => {

    assert.equal(
        hashesMatch("123", "123"),
        false
    );
});

test("Emissao valida nao retorna codigo ao cliente", async () => {

    const {
        customer,
        service,
        documents,
        sent
    } = fixture();

    const response =
        await service.issue(customer);

    assert.equal(response.status, 200);

    assert.equal(response.code, "LOGIN_CODE_SENT");

    assert.equal(response.expiresInSeconds, 300);

    assert.equal(response.resendAfterSeconds, 60);

    assert.equal(sent.length, 1);

    const stored =
        documents.get(customer._id);

    assert.notEqual(
        stored.codeHash,
        "123456"
    );

    assert.equal(stored.code, undefined);

    assert.ok(
        !JSON.stringify(response)
            .includes("123456")
    );
});

test("Reenvio imediato bloqueado", async () => {

    const {
        customer,
        service,
        sent
    } = fixture();

    await service.issue(customer);

    const response =
        await service.issue(customer);

    assert.equal(response.status, 429);

    assert.equal(
        response.code,
        "LOGIN_CODE_RESEND_COOLDOWN"
    );

    assert.equal(sent.length, 1);
});

test("Emissoes simultaneas geram um unico envio", async () => {

    const {
        customer,
        service,
        sent
    } = fixture();

    const responses = await Promise.all([

        service.issue(customer),

        service.issue(customer),

        service.issue(customer)
    ]);

    assert.equal(

        responses.filter(
            item => item.status === 200
        ).length,

        1
    );

    assert.equal(sent.length, 1);
});

test("Reenvio permitido apos intervalo", async () => {

    const {
        customer,
        service,
        advance,
        sent
    } = fixture();

    await service.issue(customer);

    advance(RESEND_INTERVAL_MS);

    const response =
        await service.issue(customer);

    assert.equal(response.status, 200);

    assert.equal(sent.length, 2);
});

test("Novo codigo invalida codigo anterior", async () => {

    const {
        customer,
        service,
        advance,
        changeCode
    } = fixture();

    await service.issue(customer);

    advance(RESEND_INTERVAL_MS);

    changeCode("654321");

    await service.issue(customer);

    const oldCode =
        await service.verify(
            customer,
            "123456"
        );

    assert.equal(oldCode.status, 401);

    const newCode =
        await service.verify(
            customer,
            "654321"
        );

    assert.equal(newCode.verified, true);
});

test("Codigo correto autenticado", async () => {

    const {
        customer,
        service
    } = fixture();

    await service.issue(customer);

    const response =
        await service.verify(
            customer,
            "123456"
        );

    assert.equal(response.status, 200);

    assert.equal(response.verified, true);
});

test("Codigo consumido nao pode ser reutilizado", async () => {

    const {
        customer,
        service
    } = fixture();

    await service.issue(customer);

    await service.verify(
        customer,
        "123456"
    );

    const response =
        await service.verify(
            customer,
            "123456"
        );

    assert.equal(response.status, 401);
});

test("Consumo simultaneo permite uma unica autenticacao", async () => {

    const {
        customer,
        service
    } = fixture();

    await service.issue(customer);

    const responses = await Promise.all([

        service.verify(customer, "123456"),

        service.verify(customer, "123456"),

        service.verify(customer, "123456")
    ]);

    assert.equal(

        responses.filter(
            item => item.verified
        ).length,

        1
    );
});

test("Codigo incorreto incrementa tentativas", async () => {

    const {
        customer,
        service,
        documents
    } = fixture();

    await service.issue(customer);

    const response =
        await service.verify(
            customer,
            "000000"
        );

    assert.equal(response.status, 401);

    assert.equal(

        documents.get(customer._id).attempts,

        1
    );
});

test("Cinco tentativas bloqueiam o codigo", async () => {

    const {
        customer,
        service
    } = fixture();

    await service.issue(customer);

    for (
        let index = 0;
        index < MAX_ATTEMPTS;
        index++
    ) {

        await service.verify(
            customer,
            "000000"
        );
    }

    const response =
        await service.verify(
            customer,
            "123456"
        );

    assert.equal(response.status, 429);
});

test("Tentativas simultaneas respeitam limite", async () => {

    const {
        customer,
        service,
        documents
    } = fixture();

    await service.issue(customer);

    await Promise.all(

        Array.from(
            { length: 20 },
            () =>
                service.verify(
                    customer,
                    "000000"
                )
        )
    );

    assert.equal(

        documents.get(customer._id).attempts,

        MAX_ATTEMPTS
    );

    const response =
        await service.verify(
            customer,
            "123456"
        );

    assert.equal(response.status, 429);
});

test("Codigo expira exatamente no limite de validade", async () => {

    const {
        customer,
        service,
        advance
    } = fixture();

    await service.issue(customer);

    advance(CODE_VALIDITY_MS);

    const response =
        await service.verify(
            customer,
            "123456"
        );

    assert.equal(response.status, 401);
});

test("Conta desativada nao recebe codigo", async () => {

    const {
        customer,
        service,
        sent
    } = fixture();

    customer.active = false;

    const response =
        await service.issue(customer);

    assert.equal(response.status, 403);

    assert.equal(sent.length, 0);
});

test("Conta desativada nao autentica com codigo valido", async () => {

    const {
        customer,
        service
    } = fixture();

    await service.issue(customer);

    customer.active = false;

    const response =
        await service.verify(
            customer,
            "123456"
        );

    assert.equal(response.status, 403);
});

test("Falha no envio invalida codigo", async () => {

    const {
        customer,
        service,
        documents
    } = fixture(async () => {

        throw new Error("Falha simulada");
    });

    const response =
        await service.issue(customer);

    assert.equal(response.status, 502);

    assert.equal(

        documents.get(customer._id).status,

        "failed"
    );

    const verification =
        await service.verify(
            customer,
            "123456"
        );

    assert.equal(verification.status, 401);
});

test("Falha no envio preserva intervalo de reenvio", async () => {

    const {
        customer,
        service
    } = fixture(async () => {

        throw new Error("Falha simulada");
    });

    await service.issue(customer);

    const response =
        await service.issue(customer);

    assert.equal(response.status, 429);
});

test("Falha antiga nao invalida emissao mais recente", async () => {

    let rejectFirst;

    const pendingDelivery = new Promise(
        (resolve, reject) => {

            rejectFirst = reject;
        }
    );

    const {
        customer,
        service,
        advance,
        changeCode,
        documents
    } = fixture(async payload => {

        if (payload.code === "123456") {

            await pendingDelivery;
        }
    });

    const first =
        service.issue(customer);

    await new Promise(
        resolve => setImmediate(resolve)
    );

    advance(RESEND_INTERVAL_MS);

    changeCode("654321");

    const second =
        await service.issue(customer);

    assert.equal(second.status, 200);

    rejectFirst(
        new Error("Falha antiga")
    );

    await first;

    assert.equal(

        documents.get(customer._id).status,

        "active"
    );

    const verification =
        await service.verify(
            customer,
            "654321"
        );

    assert.equal(
        verification.verified,
        true
    );
});

test("Cliente sem codigo recebe resposta invalida", async () => {

    const {
        customer,
        service
    } = fixture();

    const response =
        await service.verify(
            customer,
            "123456"
        );

    assert.equal(response.status, 401);
});

test("Codigo com formato invalido rejeitado", async () => {

    const {
        customer,
        service
    } = fixture();

    await service.issue(customer);

    const response =
        await service.verify(
            customer,
            "ABCDEF"
        );

    assert.equal(response.status, 400);
});

test("Codigos de clientes diferentes permanecem isolados", async () => {

    const {
        customer,
        service,
        changeCode
    } = fixture();

    const other = {

        _id: "customer-2",

        active: true,

        email: "outro@example.test"
    };

    await service.issue(customer);

    changeCode("654321");

    await service.issue(other);

    const response =
        await service.verify(
            other,
            "123456"
        );

    assert.equal(response.status, 401);
});

test("Modelo declara indice TTL", () => {

    const LoginCode =
        require("../models/loginCode");

    const indexes =
        LoginCode.schema.indexes();

    assert.ok(

        indexes.some(
            ([fields, options]) =>

                fields.expiresAt === 1 &&

                options.expireAfterSeconds === 0
        )
    );
});

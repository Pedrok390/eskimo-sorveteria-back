"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const {
    hashLoginCode,
    createCustomerLoginCodeService
} = require("../services/customerLoginCode");

const {
    getAuthorizedOrderStores,
    restrictOrderStore
} = require("../utils/authorizedOrderStores");

const {
    verifyMercadoPagoSignature
} = require("../utils/mercadoPagoWebhookSignature");

const idA = "507f1f77bcf86cd799439011";

const idB = "507f1f77bcf86cd799439012";

const secret = "fixture-secret-not-for-production";

const hashInput = {

    customerId: idA,

    issueId: crypto.randomUUID(),

    code: "012345",

    secret
};

test("Hash vinculado a versao da senha", () => {

    assert.notEqual(

        hashLoginCode({

            ...hashInput,

            passwordVersion: 0
        }),

        hashLoginCode({

            ...hashInput,

            passwordVersion: 1
        })
    );
});

test("Codigo de versao anterior nao autentica", async () => {

    let consumed = false;

    const model = {

        async findOne() {

            return {

                issueId: hashInput.issueId,

                attempts: 0,

                codeHash: hashLoginCode({

                    ...hashInput,

                    passwordVersion: 0
                })
            };
        },

        async findOneAndUpdate(filter, update) {

            if (update.$set?.status === "consumed") {

                consumed = true;
            }

            return { attempts: 1 };
        }
    };

    const service =
        createCustomerLoginCodeService({

            LoginCode: model,

            secret,

            deliver: async () => {}
        });

    const result = await service.verify({

        _id: idA,

        active: true,

        passwordVersion: 1

    }, "012345");

    assert.equal(result.verified, undefined);

    assert.equal(result.status, 401);

    assert.equal(consumed, false);
});

function fakeStore(expected, ids) {

    return {

        find(filter) {

            assert.deepEqual(filter, expected);

            return {

                select(fields) {

                    assert.equal(fields, "_id");

                    return {

                        async lean() {

                            return ids.map(_id => ({ _id }));
                        }
                    };
                }
            };
        }
    };
}

test("Owner acessa somente unidades vinculadas", async () => {

    const stores = await getAuthorizedOrderStores({

        _id: idA,

        active: true,

        role: "owner"

    }, fakeStore({

        active: true,

        owners: idA

    }, [idB]));

    assert.deepEqual(stores, [idB]);
});

test("Funcionario acessa somente a unidade designada", async () => {

    const stores = await getAuthorizedOrderStores({

        _id: idA,

        active: true,

        role: "employee",

        store: idB

    }, fakeStore({

        active: true,

        _id: idB

    }, [idB]));

    assert.deepEqual(stores, [idB]);
});

test("Conta desativada nao consulta unidades", async () => {

    await assert.rejects(

        getAuthorizedOrderStores({

            _id: idA,

            active: false,

            role: "owner"

        }, {}),

        error => error.statusCode === 403
    );
});

test("Cliente nao possui acesso administrativo", async () => {

    await assert.rejects(

        getAuthorizedOrderStores({

            _id: idA,

            active: true,

            role: "customer"

        }, {}),

        error => error.statusCode === 403
    );
});

test("Listagem sem loja continua limitada", () => {

    assert.deepEqual(

        restrictOrderStore([idA], undefined),

        { $in: [idA] }
    );
});

test("Loja autorizada aceita", () => {

    assert.equal(

        restrictOrderStore([idA], idA),

        idA
    );
});

test("Outra unidade rejeitada", () => {

    assert.throws(

        () => restrictOrderStore([idA], idB),

        error => error.statusCode === 403
    );
});

test("Identificador de unidade como objeto rejeitado", () => {

    assert.throws(

        () => restrictOrderStore([idA], { invalid: true }),

        error => error.statusCode === 400
    );
});

test("Ausencia de unidades nao libera acesso global", () => {

    assert.deepEqual(

        restrictOrderStore([], undefined),

        { $in: [] }
    );
});

function signedRequest() {

    const paymentId = "123456";

    const requestId = crypto.randomUUID();

    const ts = String(Date.now());

    const manifest =
        "id:" + paymentId + ";" +
        "request-id:" + requestId + ";" +
        "ts:" + ts + ";";

    const hash =
        crypto.createHmac("sha256", secret)
            .update(manifest)
            .digest("hex");

    const headers = {

        "x-signature":
            "ts=" + ts + ",v1=" + hash,

        "x-request-id":
            requestId
    };

    return {

        headers,

        query: {
            "data.id": paymentId
        },

        get(name) {

            return headers[name];
        }
    };
}

test("Webhook autentico aceito", () => {

    const req = signedRequest();

    const result =
        verifyMercadoPagoSignature(req, secret);

    assert.equal(
        result.paymentId,
        "123456"
    );

    assert.match(
        result.eventKey,
        /^[a-f0-9]{64}$/
    );
});

test("Webhook sem assinatura rejeitado", () => {

    const req = signedRequest();

    delete req.headers["x-signature"];

    assert.equal(
        verifyMercadoPagoSignature(req, secret),
        null
    );
});

test("Webhook adulterado rejeitado", () => {

    const req = signedRequest();

    req.query["data.id"] = "654321";

    assert.equal(
        verifyMercadoPagoSignature(req, secret),
        null
    );
});

test("Webhook com segredo incorreto rejeitado", () => {

    assert.equal(

        verifyMercadoPagoSignature(
            signedRequest(),
            "wrong-secret"
        ),

        null
    );
});

test("Campos de assinatura duplicados rejeitados", () => {

    const req = signedRequest();

    req.headers["x-signature"] += ",ts=123";

    assert.equal(
        verifyMercadoPagoSignature(req, secret),
        null
    );
});

test("Identificador de pagamento invalido rejeitado", () => {

    const req = signedRequest();

    req.query["data.id"] = ["123456"];

    assert.equal(
        verifyMercadoPagoSignature(req, secret),
        null
    );
});

test("Evento repetido possui a mesma identidade", () => {

    const req = signedRequest();

    const first =
        verifyMercadoPagoSignature(req, secret);

    const second =
        verifyMercadoPagoSignature(req, secret);

    assert.equal(
        first.eventKey,
        second.eventKey
    );
});

"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");

require("dotenv").config({ quiet: true });

const mongoose = require("mongoose");
const express = require("express");
const bcrypt = require("bcryptjs");

const DATABASE = "eskimo_approval_test";

const URI =
    "mongodb://127.0.0.1:27017/eskimo_approval_test";

assert.equal(process.env.NODE_ENV, "development");

assert.equal(
    process.env.APPROVAL_DATABASE,
    DATABASE
);

assert.equal(process.env.MONGODB_URI, URI);

// Configuracoes exclusivas deste processo.

const secret =
    crypto.randomBytes(48).toString("hex");

process.env.JWT_SECRET = secret;
process.env.CUSTOMER_JWT_SECRET = secret;

process.env.PIX_REQUEST_HASH_SECRET =
    crypto.randomBytes(32).toString("hex");

process.env.PAYMENTS_V2_ENABLED = "true";

function newId() {

    return new mongoose.Types.ObjectId();
}

const customerAId = newId();
const customerBId = newId();

const storeId = newId();

const pixAId = newId();
const pixBId = newId();

const checkoutAId = newId();
const checkoutBId = newId();

const orderAId = newId();
const orderBId = newId();

const addressAId = newId();
const addressBId = newId();

const requestA = crypto.randomUUID();
const requestB = crypto.randomUUID();

process.env.MP_TEST_STORE_ID =
    String(storeId);

process.env.MP_TEST_BUYER_CLIENT_ID =
    String(customerAId);

// Bloqueio de integracoes reais.

let externalCalls = 0;

function forbidden() {

    externalCalls++;

    throw new Error(
        "Servico externo proibido neste teste."
    );
}

function mockModule(filename, exports) {

    const id = require.resolve(filename);

    require.cache[id] = {
        id,
        filename: id,
        loaded: true,
        exports
    };
}

mockModule(
    "../services/uber/uberQuotes",
    {
        createUberQuote: forbidden
    }
);

mockModule(
    "../services/payments/mercadoPagoPix",
    {
        createPixPayment: forbidden,
        getPixPayment: forbidden
    }
);

mockModule(
    "../utils/resend",
    {
        emails: {
            send: forbidden
        }
    }
);

const Client = require("../models/clients");
const Order = require("../models/orders");
const Checkout = require("../models/checkouts");
const PixCheckout = require("../models/pixCheckouts");

const CustomerSession =
    require("../models/customerSession");

const customerAuth =
    require("../middlewares/customerAuth");

const managementAuth =
    require("../middlewares/auth");

const {
    getCustomerSessionService
} = require("../services/customerSession");

const {
    getCustomerOrderHistory
} = require("../controllers/onlineOrders");

const {
    findCustomerCheckout
} = require("../services/checkout/checkoutViewService");

const {
    cancelOnlineCheckout,
    refreshOnlineCheckout
} = require("../services/checkout/checkoutFlowService");

const pixRouter =
    require("../routes/pixCheckout");

const checkoutRouter =
    require("../routes/checkoutV2");

const deliveryRouter =
    require("../routes/delivery");

let server;
let base;
let checks = 0;
let cleanupAuthorized = false;

const originalFetch = global.fetch;

function guardDatabase() {

    assert.equal(
        mongoose.connection.readyState,
        1
    );

    assert.equal(
        mongoose.connection.name,
        DATABASE
    );

    assert.equal(
        mongoose.connection.host,
        "127.0.0.1"
    );

    assert.equal(
        process.env.MONGODB_URI,
        URI
    );
}

function success(message) {

    checks++;

    console.log("[OK]", message);
}

async function request(method, path, token, body) {

    const headers = {};

    if (token) {

        headers.Authorization =
            "Bearer " + token;
    }

    if (body !== undefined) {

        headers["Content-Type"] =
            "application/json";
    }

    const response = await fetch(

        base + path,

        {
            method,
            headers,
            redirect: "error",

            ...(body === undefined

                ? {}

                : {
                    body: JSON.stringify(body)
                }
            ),

            signal: AbortSignal.timeout(15000)
        }
    );

    return {
        status: response.status,
        data: await response.json(),
        headers: response.headers
    };
}

function expect(response, status, label) {

    assert.equal(
        response.status,
        status,
        label
    );

    return response.data;
}

async function main() {

    try {

        await mongoose.connect(URI, {
            dbName: DATABASE,
            serverSelectionTimeoutMS: 5000
        });

        guardDatabase();

        const fixtures = [

            [Client, [customerAId, customerBId]],

            [PixCheckout, [pixAId, pixBId]],

            [Checkout, [checkoutAId, checkoutBId]],

            [Order, [orderAId, orderBId]]
        ];

        for (const [model, ids] of fixtures) {

            assert.equal(

                await model.countDocuments({
                    _id: { $in: ids }
                }),

                0
            );
        }

        cleanupAuthorized = true;

        const hash = await bcrypt.hash(

            crypto.randomBytes(24).toString("hex"),

            10
        );

        const address = {

            label: "Casa",
            street: "Rua Ficticia",
            number: "10",
            neighborhood: "Campinho",
            city: "Rio de Janeiro",
            state: "RJ",
            zipCode: "21330000"
        };

        const customerA = await Client.create({

            _id: customerAId,

            name: "Cliente A - Approval",

            email:
                "ownership-" +
                customerAId +
                "@example.test",

            phone: "21999999999",

            password: hash,

            addresses: [{
                ...address,
                _id: addressAId
            }]
        });

        const customerB = await Client.create({

            _id: customerBId,

            name: "Cliente B - Approval",

            email:
                "ownership-" +
                customerBId +
                "@example.test",

            phone: "21999999998",

            password: hash,

            addresses: [{
                ...address,
                _id: addressBId
            }]
        });

        const quoteExpiresAt =
            new Date(Date.now() + 600000);

        // Fixtures independentes, sem cobrancas reais.

        for (const fixture of [

            {
                client: customerAId,
                pix: pixAId,
                checkout: checkoutAId,
                address: addressAId,
                requestId: requestA,
                amount: 1100
            },

            {
                client: customerBId,
                pix: pixBId,
                checkout: checkoutBId,
                address: addressBId,
                requestId: requestB,
                amount: 2200
            }

        ]) {

            await PixCheckout.create({

                _id: fixture.pix,

                client: fixture.client,

                store: storeId,

                addressId: fixture.address,

                requestId: fixture.requestId,

                requestHash:
                    crypto.randomBytes(32)
                        .toString("hex"),

                cartCalculation: {
                    total: fixture.amount / 100
                },

                deliveryAddress: address,

                amountInCents: fixture.amount,

                delivery: {

                    quoteId: crypto.randomUUID(),

                    expiresAt: quoteExpiresAt,

                    feeInCents: 100
                },

                status: "creating"
            });

            await Checkout.create({

                _id: fixture.checkout,

                client: fixture.client,

                store: storeId,

                channel: "online",

                requestId: fixture.requestId,

                requestHash:
                    crypto.randomBytes(32)
                        .toString("hex"),

                cartCalculation: {
                    total: fixture.amount / 100
                },

                amountInCents: fixture.amount,

                currency: "BRL",

                addressId: fixture.address,

                delivery: {
                    feeInCents: 100
                },

                status: "open"
            });
        }

        // Registros minimos para testar exclusivamente
        // a consulta de historico. Nao criar venda real,
        // reservar estoque ou gerar pagamento.

        await Order.collection.insertMany([

            {
                _id: orderAId,
                client: customerAId,
                store: storeId,
                checkout: newId(),
                channel: "online",
                paymentSchemaVersion: 1,
                items: [],
                status: "completed",
                total: 11,
                createdAt: new Date()
            },

            {
                _id: orderBId,
                client: customerBId,
                store: storeId,
                checkout: newId(),
                channel: "online",
                paymentSchemaVersion: 1,
                items: [],
                status: "completed",
                total: 22,
                createdAt: new Date()
            }

        ]);

        const sessions =
            getCustomerSessionService();

        const tokenA =
            await sessions.issue(customerA);

        const tokenB =
            await sessions.issue(customerB);

        success(
            "Dois clientes e sessoes independentes preparados"
        );

        const app = express();

        app.use(express.json());

        app.use((req, res, next) => {

            guardDatabase();

            next();
        });

        app.use("/pix", pixRouter);

        app.use("/v2", checkoutRouter);

        app.use("/delivery", deliveryRouter);

        // Utilizar o controller real com o middleware
        // real. A rota original de pedidos sera
        // conferida separadamente no relatorio.

        app.use("/orders", require("../routes/orders"));

        app.get(
            "/management",
            managementAuth,
            (req, res) => res.send({ ok: true })
        );

        app.use(
            require("../middlewares/apiErrorHandler")
        );

        server = await new Promise((resolve, reject) => {

            const listener = app.listen(

                0,

                "127.0.0.1",

                () => resolve(listener)
            );

            listener.once("error", reject);
        });

        base =
            "http://127.0.0.1:" +
            server.address().port;

        // Permitir fetch apenas ao servidor
        // HTTP temporario deste teste.

        global.fetch = (input, options) => {

            const url = new URL(input);

            if (url.origin !== base) {

                return forbidden();
            }

            return originalFetch(input, options);
        };

        // =================================
        // HISTORICO DE PEDIDOS
        // =================================

        const historyA = expect(

            await request(
                "GET",
                "/orders/my",
                tokenA
            ),

            200,

            "Historico do cliente A"
        );

        assert.equal(historyA.length, 1);

        assert.equal(
            historyA[0]._id,
            String(orderAId)
        );

        success("Cliente A recebe somente seus pedidos");

        const historyB = expect(

            await request(
                "GET",
                "/orders/my",
                tokenB
            ),

            200,

            "Historico do cliente B"
        );

        assert.equal(historyB.length, 1);

        assert.equal(
            historyB[0]._id,
            String(orderBId)
        );

        success("Cliente B recebe somente seus pedidos");

        expect(

            await request("GET", "/orders/my"),

            401,

            "Historico sem autenticacao"
        );

        success("Historico exige sessao valida");

        // =================================
        // PIX LEGADO
        // =================================

        const ownPix = expect(

            await request(
                "GET",
                "/pix/" + pixAId,
                tokenA
            ),

            200,

            "Consulta Pix proprio"
        );

        assert.equal(
            ownPix.checkoutId,
            String(pixAId)
        );

        success("Cliente consulta seu proprio Pix");

        expect(

            await request(
                "GET",
                "/pix/" + pixBId,
                tokenA
            ),

            404,

            "Consulta Pix alheio"
        );

        success("Pix de outro cliente inacessivel");

        expect(

            await request(
                "GET",
                "/pix/request/" + requestB,
                tokenA
            ),

            404,

            "RequestId de outro cliente"
        );

        success("RequestId alheio nao revela pagamento");

        expect(

            await request(
                "GET",
                "/pix/" + pixAId
            ),

            401,

            "Pix sem token"
        );

        success("Pix exige autenticacao");

        // =================================
        // CHECKOUT V2
        // =================================

        const ownCheckout = expect(

            await request(
                "GET",
                "/v2/" + checkoutAId,
                tokenA
            ),

            200,

            "Checkout proprio"
        );

        assert.equal(
            ownCheckout.checkoutId,
            String(checkoutAId)
        );

        success("Checkout V2 proprio acessivel");

        for (const [method, route] of [

            ["GET", "/v2/" + checkoutBId],

            ["GET", "/v2/request/" + requestB],

            ["POST", "/v2/" + checkoutBId + "/refresh"],

            ["POST", "/v2/" + checkoutBId + "/cancel"]

        ]) {

            expect(

                await request(
                    method,
                    route,
                    tokenA
                ),

                404,

                "Checkout alheio"
            );

            success(
                "Titularidade protegida: " +
                method + " " + route.split("/").at(-1)
            );
        }

        expect(

            await request(
                "GET",
                "/v2/" + checkoutBId,
                tokenB
            ),

            403,

            "Restricao ao cliente autorizado para testes"
        );

        success("Restricao atual do ambiente V2 preservada");

        // Confirmar titularidade no proprio servico,
        // independentemente da restricao do router.

        await assert.rejects(

            findCustomerCheckout({
                clientId: customerBId,
                checkoutId: checkoutAId
            }),

            error => error.statusCode === 404
        );

        await assert.rejects(

            cancelOnlineCheckout({
                clientId: customerBId,
                checkoutId: checkoutAId
            }),

            error => error.statusCode === 404
        );

        await assert.rejects(

            refreshOnlineCheckout({
                clientId: customerBId,
                checkoutId: checkoutAId
            }),

            error => error.statusCode === 404
        );

        success("Servicos V2 tambem exigem titularidade");

        // =================================
        // CONFIGURACAO INVALIDA
        // =================================

        delete process.env.MP_TEST_STORE_ID;

        try {

            await assert.rejects(

                findCustomerCheckout({

                    clientId: customerAId,

                    checkoutId: checkoutAId
                }),

                error => error.statusCode === 503
            );

            success("Checkout sem unidade configurada bloqueado");

        } finally {

            process.env.MP_TEST_STORE_ID =
                String(storeId);
        }

        // =================================
        // ENDERECO DE TERCEIROS
        // =================================

        const productId = String(newId());

        expect(

            await request(

                "POST",

                "/delivery/quote",

                tokenA,

                {

                    storeId: String(storeId),

                    addressId: String(addressBId),

                    items: [
                        {
                            productId,
                            quantity: 1
                        }
                    ]
                }
            ),

            404,

            "Endereco alheio"
        );

        success(
            "Cotacao nao pode utilizar endereco alheio"
        );

        expect(

            await request(

                "POST",

                "/delivery/quote",

                tokenA,

                {

                    storeId: String(storeId),

                    addressId: String(addressAId),

                    items: [
                        { productId, quantity: 60 },
                        { productId, quantity: 41 }
                    ]
                }
            ),

            400,

            "Quantidade acumulada invalida"
        );

        success(
            "Quantidade excessiva bloqueada antes da cotacao"
        );

        expect(

            await request(

                "POST",

                "/delivery/quote",

                tokenA,

                {

                    storeId: String(storeId),

                    addressId: String(addressAId),

                    items: [null]
                }
            ),

            400,

            "Item nulo"
        );

        success("Item invalido nao provoca erro interno");

        // =================================
        // SEPARACAO DE PERMISSOES
        // =================================

        const denied = await request(

            "GET",

            "/management",

            tokenA
        );

        assert.ok(
            [401, 403].includes(denied.status)
        );

        success(
            "Token de cliente nao concede acesso administrativo"
        );

        // =================================
        // CONFIRMAR INTEGRIDADE
        // =================================

        const checkoutB =
            await Checkout.findById(checkoutBId);

        assert.equal(
            checkoutB.status,
            "open"
        );

        assert.equal(
            checkoutB.amountInCents,
            2200
        );

        const pixB =
            await PixCheckout.findById(pixBId);

        assert.equal(
            pixB.amountInCents,
            2200
        );

        assert.equal(
            pixB.status,
            "creating"
        );

        success("Recursos do segundo cliente preservados");

        assert.equal(
            externalCalls,
            0
        );

        success(
            "Nenhuma integracao externa foi acionada"
        );

    } finally {

        global.fetch = originalFetch;

        try {

            if (server) {

                server.closeAllConnections();

                await new Promise(
                    resolve => server.close(resolve)
                );
            }

            if (cleanupAuthorized) {

                guardDatabase();

                await CustomerSession.deleteMany({

                    customer: {
                        $in: [
                            customerAId,
                            customerBId
                        ]
                    }
                });

                for (const [model, ids] of [

                    [Order, [orderAId, orderBId]],

                    [Checkout, [checkoutAId, checkoutBId]],

                    [PixCheckout, [pixAId, pixBId]],

                    [Client, [customerAId, customerBId]]

                ]) {

                    await model.deleteMany({

                        _id: { $in: ids }
                    });

                    assert.equal(

                        await model.countDocuments({

                            _id: { $in: ids }
                        }),

                        0
                    );
                }

                success(
                    "Registros exclusivos do teste removidos"
                );
            }

        } finally {

            await mongoose.disconnect();
        }
    }

    console.log("\n=====================================");
    console.log("AUTH.5D.3 - TITULARIDADE APROVADA");
    console.log("=====================================");

    console.log("Validacoes integradas:", checks);

    console.log("Banco de producao: NAO ACESSADO");

    console.log("Pagamentos reais: NAO GERADOS");

    console.log("Cotacoes Uber: NAO GERADAS");

    console.log("Emails reais: NAO ENVIADOS");
}

main().catch(error => {

    console.error(
        "[ERRO] Testes de titularidade nao aprovados."
    );

    console.error(

        error.name,

        error instanceof assert.AssertionError

            ? error.message.split("\n")[0]

            : ""
    );

    process.exitCode = 1;
});


"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const express = require("express");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");

const STORE = "111111111111111111111111";
const CLIENT = "222222222222222222222222";
const ADDRESS = "333333333333333333333333";
const PRODUCT = "444444444444444444444444";

function objectId() {
    return crypto.randomBytes(12).toString("hex");
}

// =====================================
// CONFIGURACAO EXCLUSIVA DE TESTES
// =====================================

assert.equal(process.env.NODE_ENV, "development");

assert.equal(
    process.env.APPROVAL_DATABASE,
    "eskimo_approval_test"
);

assert.equal(
    process.env.MONGODB_URI,
    "mongodb://127.0.0.1:27017/eskimo_approval_test"
);

process.env.JWT_SECRET =
    crypto.randomBytes(48).toString("hex");

process.env.PIX_REQUEST_HASH_SECRET =
    crypto.randomBytes(32).toString("hex");

process.env.PAYMENTS_V2_ENABLED = "true";

process.env.MP_TEST_STORE_ID = STORE;

process.env.MP_TEST_BUYER_CLIENT_ID = CLIENT;

process.env.MP_TEST_MERCHANT_ACCOUNT =
    "merchant-simulation";

process.env.MP_TEST_ACCESS_TOKEN =
    "disabled-real-provider";

process.env.MP_TEST_WEBHOOK_SECRET =
    "simulation-only";

process.env.MP_TEST_COLLECTOR_ID = "123456";

// =====================================
// SUBSTITUIR DEPENDENCIAS EXTERNAS
// =====================================

function installMock(modulePath, exports) {

    const filename = require.resolve(modulePath);

    require.cache[filename] = {

        id: filename,

        filename,

        loaded: true,

        exports
    };
}

const calls = {

    quotes: 0,

    checkoutCreates: 0,

    legacyCreates: 0,

    orderCreates: 0,

    charges: 0,

    legacyCharges: 0,

    recovery: 0,

    legacySync: 0,

    claims: 0
};

const store = {

    _id: STORE,

    active: true,

    onlineOrderSettings: {

        paymentMethods: {

            pix: {
                enabled: true
            }
        }
    },

    onlineHours: {

        weekly: Array.from(

            { length: 7 },

            (_, index) => ({

                weekday: index + 1,

                closed: false,

                opensAt: "00:00",

                closesAt: "24:00"
            })
        ),

        exceptions: [],

        manualClosedUntil: null
    }
};

function closeStore() {

    store.onlineHours.manualClosedUntil =
        new Date(
            Date.now() + 3600000
        ).toISOString();
}

function openStore() {

    store.onlineHours.manualClosedUntil = null;
}

const address = {

    _id: ADDRESS,

    toObject() {

        return {

            _id: ADDRESS,

            street: "Endereco experimental",

            number: "100",

            city: "Rio de Janeiro",

            state: "RJ",

            zipCode: "20000000"
        };
    }
};

const client = {

    _id: CLIENT,

    active: true,

    name: "Cliente experimental",

    email: "checkout@example.invalid",

    phone: "21900000000",

    addresses: {

        id(id) {

            return String(id) === ADDRESS
                ? address
                : null;
        }
    }
};

const checkouts = [];
const legacyCheckouts = [];
const orders = [];
const payments = [];
const attempts = [];

function findRecord(records, filter) {

    return records.find(record =>

        Object.entries(filter).every(

            ([key, value]) =>

                String(record[key]) === String(value)
        )

    ) || null;
}

function insertRecord(records, data) {

    const record = {

        ...data,

        _id: objectId()
    };

    records.push(record);

    return record;
}

const fixtureSessionToken =
    crypto.randomBytes(48).toString("hex");

const fixtureSessionId =
    crypto.randomUUID();

installMock("../services/customerSession", {

    getCustomerSessionService() {

        return {

            async authenticate(token) {

                // Apenas a sessao exclusiva deste teste
                // pode ser autenticada.

                if (token !== fixtureSessionToken) {

                    return null;
                }

                return {

                    customerId: CLIENT,

                    sessionId: fixtureSessionId,

                    passwordVersion: 0
                };
            }
        };
    }
});

installMock("../models/stores", {

    async findById(id) {

        return String(id) === STORE
            ? store
            : null;
    }
});

installMock("../models/clients", {

    async findById(id) {

        return String(id) === CLIENT
            ? client
            : null;
    }
});

installMock("../models/checkouts", {

    async findOne(filter) {

        return findRecord(checkouts, filter);
    },

    async create(data) {

        calls.checkoutCreates++;

        return insertRecord(checkouts, data);
    }
});

installMock("../models/pixCheckouts", {

    async findOne(filter) {

        return findRecord(legacyCheckouts, filter);
    },

    async create(data) {

        calls.legacyCreates++;

        return insertRecord(legacyCheckouts, {

            ...data,

            payment: {

                provider: "mercado_pago",

                method: "pix",

                status: "creating"
            },

            async save() {

                return this;
            }
        });
    }
});

installMock("../models/orders", {

    async findOne(filter) {

        return findRecord(orders, filter);
    },

    async findOneAndUpdate(filter) {

        const order = findRecord(orders, {

            _id: filter._id,

            store: filter.store
        });

        assert.ok(order);

        assert.equal(order.status, "pending");

        assert.equal(order.paymentStatus, "unpaid");

        assert.equal(

            order.stockReservation.status,

            "reserved"
        );

        return order;
    }
});

installMock("../models/payments", {

    find(filter) {

        return {

            async limit(max) {

                return payments.filter(payment =>

                    Object.entries(filter).every(

                        ([key, value]) =>

                            String(payment[key]) ===
                            String(value)
                    )

                ).slice(0, max);
            }
        };
    },

    findOne(filter) {

        return {

            async session() {

                return findRecord(payments, {

                    _id: filter._id,

                    order: filter.order,

                    store: filter.store
                });
            }
        };
    }
});

installMock("../models/paymentAttempts", {

    find(filter) {

        return {

            async limit(max) {

                return attempts.filter(attempt =>

                    String(attempt.payment) ===
                    String(filter.payment)

                ).slice(0, max);
            }
        };
    },

    async findOneAndUpdate(filter, update) {

        calls.claims++;

        const attempt = findRecord(attempts, {

            _id: filter._id,

            payment: filter.payment
        });

        assert.ok(attempt);

        assert.equal(
            attempt.dispatchStartedAt,
            null
        );

        assert.equal(
            attempt.providerPaymentId,
            null
        );

        Object.assign(attempt, update.$set);

        return attempt;
    }
});

// =====================================
// CARRINHO E UBER SIMULADOS
// =====================================

async function calculateCart({

    deliveryFee = 0

}) {

    return {

        items: [{

            productId: PRODUCT,

            quantity: 1,

            unitPrice: 10,

            total: 10
        }],

        subtotal: 10,

        deliveryFee,

        total: 10 + deliveryFee
    };
}

calculateCart.forOrder = calculateCart;

installMock(
    "../utils/calculateCart",
    calculateCart
);

let closeDuringQuote = false;

installMock("../services/uber/uberQuotes", {

    async createUberQuote() {

        calls.quotes++;

        if (closeDuringQuote) {

            closeStore();
        }

        return {

            quoteId: "quote-simulation",

            currency: "BRL",

            feeInCents: 200,

            expiresAt: new Date(

                Date.now() + 600000

            ).toISOString()
        };
    }
});

// =====================================
// SERVICOS FINANCEIROS SIMULADOS
// =====================================

installMock("../services/orders/orderService", {

    async createOrderFromCheckout({

        checkoutId,

        storeId,

        clientId

    }) {

        const existing = findRecord(orders, {

            checkout: checkoutId
        });

        if (existing) return existing;

        calls.orderCreates++;

        const checkout = findRecord(checkouts, {

            _id: checkoutId
        });

        assert.ok(checkout);

        checkout.status = "submitted";

        return insertRecord(orders, {

            checkout: checkoutId,

            client: clientId,

            store: storeId,

            channel: "online",

            paymentSchemaVersion: 2,

            paymentEnvironment: "test",

            status: "pending",

            paymentStatus: "unpaid",

            stockReservation: {

                status: "reserved"
            }
        });
    }
});

installMock("../services/payments/paymentService", {

    async createPayment(data) {

        const existing = findRecord(payments, {

            order: data.orderId
        });

        if (existing) return existing;

        return insertRecord(payments, {

            order: data.orderId,

            store: data.storeId,

            method: "pix",

            status: "processing",

            amountInCents: data.amountInCents,

            currency: "BRL",

            approvedAt: null
        });
    }
});

installMock(
    "../services/payments/paymentAttemptService",
    {

        async createPaymentAttempt(data) {

            const existing = findRecord(attempts, {

                payment: data.paymentId
            });

            if (existing) return existing;

            return insertRecord(attempts, {

                payment: data.paymentId,

                provider: "mercado_pago",

                processingMode: "integrated",

                environment: "test",

                merchantAccount:
                    process.env.MP_TEST_MERCHANT_ACCOUNT,

                status: "creating",

                active: true,

                dispatchStartedAt: null,

                providerPaymentId: null,

                expiresAt: new Date(

                    Date.now() + 3600000
                )
            });
        }
    }
);

// Nenhum gateway externo sera carregado.

installMock(
    "../services/payments/providers/mercadoPago/gateway",
    {}
);

installMock(
    "../services/payments/providerAdapters",
    {

        createProviderAdapters() {

            return {

                getProviderAdapter() {

                    return {

                        async createPayment() {

                            calls.charges++;

                            return {

                                simulation: true
                            };
                        }
                    };
                }
            };
        }
    }
);

installMock(
    "../services/payments/paymentSyncService",
    {

        async applyProviderResult({

            attemptId,

            providerResult

        }) {

            assert.equal(
                providerResult.simulation,
                true
            );

            const attempt = findRecord(attempts, {

                _id: attemptId
            });

            assert.ok(attempt);

            attempt.providerPaymentId =
                "simulation-" + attemptId;

            attempt.status = "pending";

            attempt.pix = {

                qrCode: "PIX-EXCLUSIVAMENTE-SIMULADO"
            };

            return {};
        }
    }
);

installMock(
    "../services/payments/paymentRecoveryService",
    {

        async recoverIntegratedPayment() {

            calls.recovery++;

            return {

                recoveryStatus: "pending"
            };
        },

        async cancelIntegratedPayment() {

            throw new Error(
                "Cancelamento externo nao autorizado neste teste"
            );
        }
    }
);

installMock(
    "../services/orders/orderCancellationService",
    {

        async cancelUnpaidOnlineOrder() {

            throw new Error(
                "Cancelamento fora do escopo do teste"
            );
        }
    }
);

installMock(
    "../services/orders/orderFinalizationService",
    {

        async finalizePaidOrder() {

            throw new Error(
                "Finalizacao fora do escopo do teste"
            );
        }
    }
);

installMock(
    "../services/orders/deliveryQuoteService",
    {

        async ensureValidDeliveryQuote() {

            throw new Error(
                "Entrega real bloqueada"
            );
        }
    }
);

installMock(
    "../services/payments/mercadoPagoPix",
    {

        async createPixPayment() {

            calls.legacyCharges++;

            return {

                paymentId: "legacy-simulation",

                status: "pending",

                qrCode: "PIX-LEGADO-SIMULADO",

                qrCodeBase64: null,

                ticketUrl: null,

                expiresAt: new Date(

                    Date.now() + 3600000

                ).toISOString()
            };
        }
    }
);

installMock(
    "../services/payments/syncPixPayment",
    {

        async syncPixPayment(checkout) {

            calls.legacySync++;

            return checkout;
        }
    }
);

// =====================================
// CARREGAR ROTAS E SERVICOS REAIS
// =====================================

const originalRateLimitModule =
    require("express-rate-limit");

const checkoutTestLimiters = [];

installMock("express-rate-limit", {

    ...originalRateLimitModule,

    rateLimit(options) {

        // Utilizar o limitador verdadeiro, com
        // todas as configuracoes originais.

        const limiter =
            originalRateLimitModule.rateLimit(options);

        assert.equal(

            typeof limiter.resetKey,

            "function"
        );

        checkoutTestLimiters.push(limiter);

        return limiter;
    }
});

async function resetCheckoutHttpLimits() {

    assert.ok(

        checkoutTestLimiters.length > 0,

        "Limitadores HTTP nao localizados"
    );

    for (const limiter of checkoutTestLimiters) {

        await limiter.resetKey(

            "customer:" + String(CLIENT)
        );
    }
}

const v2Router =
    require("../routes/checkoutV2");

const legacyRouter =
    require("../routes/pixCheckout");

const {
    prepareOnlineCheckout
} = require(
    "../services/checkout/checkoutService"
);

const {
    processIntegratedPayment
} = require(
    "../services/payments/paymentProcessor"
);

function payload() {

    return {

        storeId: STORE,

        addressId: ADDRESS,

        items: [{

            productId: PRODUCT,

            quantity: 1
        }],

        cpf: "52998224725",

        requestId: crypto.randomUUID(),

        expectedAmountInCents: 1200
    };
}

// =====================================
// TESTES HTTP INTEGRADOS
// =====================================

test(

    "Rotas reais de checkout com integracoes simuladas",

    {

        timeout: 30000
    },

    async t => {

        assert.equal(
            mongoose.connection.readyState,
            0
        );

        t.mock.method(

            mongoose,

            "startSession",

            async () => ({

                async withTransaction(callback) {

                    await callback();
                },

                async endSession() {}
            })
        );

        const app = express();

        app.use(express.json());

        app.use("/checkout/v2", v2Router);

        app.use("/checkout/pix", legacyRouter);

        app.use((error, req, res, next) => {

            res.status(
                error.statusCode || 500
            ).json({

                code: error.code || null,

                message: error.message
            });
        });

        const server =
            app.listen(0, "127.0.0.1");

        try {

            if (!server.listening) {

                await new Promise(resolve =>

                    server.once("listening", resolve)
                );
            }

            const base =
                "http://127.0.0.1:" +
                server.address().port;

            const token = fixtureSessionToken;

            const obsoleteToken = jwt.sign({

                _id: CLIENT,

                type: "customer"

            }, process.env.JWT_SECRET, {

                algorithm: "HS256",

                expiresIn: "10m"
            });

            async function request(

                route,

                body,

                {

                    authorized = true,

                    bearerToken = token,

                    method = body ? "POST" : "GET"

                } = {}

            ) {

                const response = await fetch(

                    base + route,

                    {

                        method,

                        headers: {

                            ...(authorized

                                ? {

                                    Authorization:
                                        "Bearer " + bearerToken
                                }

                                : {}),

                            "Content-Type":
                                "application/json"
                        },

                        ...(body

                            ? {

                                body:
                                    JSON.stringify(body)
                            }

                            : {}),

                        signal:
                            AbortSignal.timeout(5000)
                    }
                );

                return {

                    status: response.status,

                    data: response.status === 429

                        ? {
                            message: await response.text()
                        }

                        : await response.json()
                };
            }

await t.test(

                "Checkout rejeita sessao invalida e token antigo",

                async () => {

                    openStore();

                    const before =
                        structuredClone(calls);

                    for (const route of [

                        "/checkout/v2",

                        "/checkout/pix"

                    ]) {

                        const invalid = await request(

                            route,

                            payload(),

                            {

                                bearerToken:
                                    "invalid-session-token"
                            }
                        );

                        assert.equal(
                            invalid.status,
                            401
                        );

                        assert.equal(

                            invalid.data.code,

                            "CUSTOMER_SESSION_INVALID"
                        );

                        const obsolete = await request(

                            route,

                            payload(),

                            {

                                bearerToken:
                                    obsoleteToken
                            }
                        );

                        assert.equal(
                            obsolete.status,
                            401
                        );

                        assert.equal(

                            obsolete.data.code,

                            "CUSTOMER_SESSION_INVALID"
                        );

                        const missing = await request(

                            route,

                            payload(),

                            {

                                authorized: false
                            }
                        );

                        assert.equal(
                            missing.status,
                            401
                        );
                    }

                    assert.deepEqual(
                        calls,
                        before
                    );
                }
            );


            await t.test(

                "iFood experimental nao permite iniciar pagamento",

                async () => {

                    openStore();

                    const before =
                        structuredClone(calls);

                    const previous =
                        store.deliverySettings;

                    store.deliverySettings = {

                        provider: "ifood",

                        enabled: false,

                        revision: 1
                    };

                    try {

                        for (const route of [

                            "/checkout/v2",

                            "/checkout/pix"

                        ]) {

                            const result = await request(

                                route,

                                payload()
                            );

                            assert.equal(

                                result.status,

                                409,

                                JSON.stringify(result.data)
                            );

                            assert.equal(

                                result.data.code,

                                "DELIVERY_UNAVAILABLE"
                            );
                        }

                        assert.deepEqual(
                            calls,
                            before
                        );

                    } finally {

                        if (previous === undefined) {

                            delete store.deliverySettings;

                        } else {

                            store.deliverySettings =
                                previous;
                        }
                    }
                }
            );

            // =====================================
            // LOJA FECHADA
            // =====================================

            await t.test(

                "Novos checkouts bloqueados nas duas rotas",

                async () => {

                    closeStore();

                    const before =
                        structuredClone(calls);

                    for (const route of [

                        "/checkout/v2",

                        "/checkout/pix"

                    ]) {

                        const result = await request(

                            route,

                            payload()
                        );

                        assert.equal(result.status, 409);

                        assert.equal(

                            result.data.code,

                            "ONLINE_STORE_CLOSED"
                        );

                        assert.equal(

                            result.data.reason,

                            "manual_closed"
                        );
                    }

                    assert.deepEqual(calls, before);
                }
            );

            // =====================================
            // LOJA ABERTA
            // =====================================

            const v2Input = payload();

            const legacyInput = payload();

            let v2Result;
            let legacyResult;

            await t.test(

                "Loja aberta permite gerar Pix simulado",

                async () => {

                    openStore();

                    v2Result = await request(

                        "/checkout/v2",

                        v2Input
                    );

                    assert.equal(

                        v2Result.status,

                        200,

                        JSON.stringify(v2Result.data)
                    );

                    assert.equal(

                        v2Result.data.payment.qrCode,

                        "PIX-EXCLUSIVAMENTE-SIMULADO"
                    );

                    legacyResult = await request(

                        "/checkout/pix",

                        legacyInput
                    );

                    assert.equal(

                        legacyResult.status,

                        201,

                        JSON.stringify(legacyResult.data)
                    );

                    assert.equal(

                        legacyResult.data.payment.qrCode,

                        "PIX-LEGADO-SIMULADO"
                    );

                    assert.equal(calls.charges, 1);

                    assert.equal(calls.legacyCharges, 1);
                }
            );

            assert.ok(v2Result?.data?.checkoutId);

            assert.ok(legacyResult?.data?.checkoutId);

            // =====================================
            // IDEMPOTENCIA APOS FECHAMENTO
            // =====================================

            await t.test(

                "Fechamento preserva cobrancas existentes",

                async () => {

                    closeStore();

                    const before =
                        structuredClone(calls);

                    const v2 = await request(

                        "/checkout/v2",

                        v2Input
                    );

                    const legacy = await request(

                        "/checkout/pix",

                        legacyInput
                    );

                    assert.equal(v2.status, 200);

                    assert.equal(legacy.status, 200);

                    assert.equal(

                        v2.data.checkoutId,

                        v2Result.data.checkoutId
                    );

                    assert.equal(

                        legacy.data.checkoutId,

                        legacyResult.data.checkoutId
                    );

                    assert.equal(

                        v2.data.payment.qrCode,

                        v2Result.data.payment.qrCode
                    );

                    assert.equal(

                        legacy.data.payment.qrCode,

                        legacyResult.data.payment.qrCode
                    );

                    assert.deepEqual(calls, before);
                }
            );

            // =====================================
            // CONSULTA E RECUPERACAO
            // =====================================

            await t.test(

                "Consulta e recuperacao permanecem acessiveis",

                async () => {

                    const v2 = await request(

                        "/checkout/v2/" +
                        v2Result.data.checkoutId
                    );

                    const legacy = await request(

                        "/checkout/pix/" +
                        legacyResult.data.checkoutId
                    );

                    assert.equal(v2.status, 200);

                    assert.equal(legacy.status, 200);

                    const refreshed = await request(

                        "/checkout/v2/" +
                        v2Result.data.checkoutId +
                        "/refresh",

                        {}
                    );

                    assert.equal(
                        refreshed.status,
                        200
                    );

                    assert.equal(calls.recovery, 1);

                    assert.equal(calls.legacySync, 1);

                    assert.equal(calls.charges, 1);

                    assert.equal(calls.legacyCharges, 1);
                }
            );

            // =====================================
            // CHECKOUT ANTIGO SEM COBRANCA
            // =====================================

            await t.test(

                "Checkout persistido sem Pix nao contorna fechamento",

                async () => {

                    openStore();

                    const input = payload();

                    const checkout =
                        await prepareOnlineCheckout({

                            ...input,

                            client,

                            method: "pix"
                        });

                    assert.ok(checkout._id);

                    closeStore();

                    const before =
                        structuredClone(calls);

                    const result = await request(

                        "/checkout/v2",

                        input
                    );

                    assert.equal(result.status, 409);

                    assert.equal(

                        result.data.code,

                        "ONLINE_STORE_CLOSED"
                    );

                    assert.deepEqual(calls, before);
                }
            );

            // =====================================
            // FECHAMENTO DURANTE COTACAO
            // =====================================

            await t.test(

                "Fechamento durante cotacao impede persistencia",

                async () => {

                    for (const route of [

                        "/checkout/v2",

                        "/checkout/pix"

                    ]) {

                        openStore();

                        const before =
                            structuredClone(calls);

                        await resetCheckoutHttpLimits();

                        closeDuringQuote = true;

                        try {

                            const result = await request(

                                route,

                                payload()
                            );

                            assert.equal(

                                result.status,

                                409
                            );

                            assert.equal(

                                result.data.code,

                                "ONLINE_STORE_CLOSED"
                            );

                            assert.deepEqual(calls, {

                                ...before,

                                quotes:
                                    before.quotes + 1
                            });

                        } finally {

                            closeDuringQuote = false;
                        }
                    }
                }
            );

            // =====================================
            // PROTECAO DIRETA DO PROCESSADOR
            // =====================================

            await t.test(

                "Processador financeiro bloqueia antes de reservar envio",

                async () => {

                    closeStore();

                    const before =
                        structuredClone(calls);

                    await assert.rejects(

                        () => processIntegratedPayment({

                            orderId: objectId(),

                            storeId: STORE,

                            paymentId: objectId(),

                            attemptId: objectId(),

                            payer: {

                                cpf: "52998224725",

                                email: client.email
                            }
                        }),

                        {

                            code: "ONLINE_STORE_CLOSED",

                            statusCode: 409
                        }
                    );

                    assert.deepEqual(calls, before);
                }
            );

            // =====================================
            // AUTENTICACAO PRESERVADA
            // =====================================

            await t.test(

                "Rotas de checkout continuam autenticadas",

                async () => {

                    for (const route of [

                        "/checkout/v2",

                        "/checkout/pix"

                    ]) {

                        const result = await request(

                            route,

                            payload(),

                            {

                                authorized: false
                            }
                        );

                        assert.equal(result.status, 401);
                    }
                }
            );


            await t.test(

                "Limite original de cinco checkouts permanece ativo",

                async () => {

                    closeStore();

                    await resetCheckoutHttpLimits();

                    const before =
                        structuredClone(calls);

                    for (const route of [

                        "/checkout/v2",

                        "/checkout/pix"

                    ]) {

                        for (let index = 0; index < 5; index++) {

                            const result = await request(

                                route,

                                payload()
                            );

                            assert.equal(

                                result.status,

                                409
                            );

                            assert.equal(

                                result.data.code,

                                "ONLINE_STORE_CLOSED"
                            );
                        }

                        const blocked = await request(

                            route,

                            payload()
                        );

                        assert.equal(

                            blocked.status,

                            429,

                            "Sexta solicitacao deveria ser bloqueada"
                        );
                    }

                    assert.deepEqual(

                        calls,

                        before
                    );
                }
            );

            assert.equal(

                mongoose.connection.readyState,

                0
            );

            console.log(

                "[OK] Nenhuma conexao MongoDB real no teste HTTP"
            );

            console.log(

                "[OK] Mercado Pago e Uber Direct simulados"
            );

        } finally {

            await new Promise(resolve =>

                server.close(resolve)
            );
        }
    }
);

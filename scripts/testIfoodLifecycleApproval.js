"use strict";

require("dotenv").config({
    quiet: true
});

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const mongoose = require("mongoose");
const readline = require("node:readline/promises");

const {
    createIfoodClient
} = require("../services/ifood/ifoodClient");

const {
    createRegistrationTransport
} = require("../services/ifood/ifoodRegistrationTransport");

const {
    createIfoodDispatchService
} = require("../services/ifood/ifoodDispatchService");

const {
    getIfoodDispatchAttemptModel
} = require("../models/ifoodDispatchAttempts");

const {
    validateDispatchEnvironment
} = require("../services/ifood/ifoodDispatchEnvironment");

// =====================================
// AMBIENTE EXCLUSIVO DE APROVACAO
// =====================================

assert.equal(process.env.IFOOD_ENV, "sandbox");

assert.equal(
    process.env.IFOOD_DELIVERY_TEST_ENABLED,
    "false"
);

const env = {

    ...process.env,

    NODE_ENV: "development",

    APPROVAL_DATABASE: "eskimo_approval_test",

    MONGODB_URI:
        "mongodb://127.0.0.1:27017/eskimo_approval_test"
};

const MERCHANT_ID =
    "75555c60-9ed3-466b-907f-d92962313af5";

const MERCHANT_NAME =
    "Teste - ESKIMO COMERC-SHP-v2";

const BASE_URL =
    "https://merchant-api.ifood.com.br";

const UUID_PATTERN =
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

// Identificadores fixos exclusivos desta aprovacao.
// Executar novamente nao cria outro pedido.

function testId(label) {

    return crypto.createHash("sha256")

        .update(
            "eskimo-ifood-lifecycle-v1:" + label
        )

        .digest("hex")

        .slice(0, 24);
}

const STORE_ID = testId("store");

const ORDER_ID = testId("order");

const client = createIfoodClient({ env });

const terminal = readline.createInterface({

    input: process.stdin,

    output: process.stdout
});

let connection;

// =====================================
// REQUISICOES CONTROLADAS
// =====================================

function safeCode(data) {

    const values = [

        data?.code,

        data?.error?.code,

        data?.errors?.[0]?.code
    ];

    return values.find(value =>

        typeof value === "string" &&

        /^[a-zA-Z0-9_-]{1,100}$/.test(value)

    ) || "NAO_INFORMADO";
}

async function request(endpoint, options = {}) {

    const token = await client.getAccessToken();

    const response = await fetch(

        BASE_URL + endpoint,

        {

            method: options.method || "GET",

            headers: {

                Authorization: "Bearer " + token,

                Accept: "application/json",

                "Content-Type": "application/json",

                ...options.headers
            },

            ...(options.body !== undefined

                ? {
                    body: JSON.stringify(options.body)
                }

                : {}),

            redirect: "error",

            signal: AbortSignal.timeout(15000)
        }
    );

    let data = null;

    if (response.status !== 204) {

        try {

            data = await response.json();

        } catch {

            // Resposta sem JSON.
        }
    }

    return {

        status: response.status,

        ok: response.ok,

        data
    };
}

// =====================================
// CONFIRMAR LOJA DE TESTE
// =====================================

async function verifyMerchant() {

    const merchants = await client.listMerchants();

    assert.ok(

        merchants.some(merchant =>

            merchant.id === MERCHANT_ID &&

            merchant.name === MERCHANT_NAME
        ),

        "Merchant de teste nao autorizado"
    );

    const merchant =
        await client.getMerchant(MERCHANT_ID);

    assert.equal(merchant.name, MERCHANT_NAME);

    assert.equal(merchant.address?.city, "Bujari");

    assert.equal(merchant.address?.state, "AC");

    assert.equal(

        merchant.status,

        "DISABLED",

        "Status do merchant mudou. Revisao necessaria."
    );

    console.log("[OK] Merchant exclusivo de teste confirmado");

    return merchant;
}

// =====================================
// REGISTRAR PEDIDO EXTERNO UMA VEZ
// =====================================

async function registerOrder(merchant, Attempt) {

    const previous = await Attempt.findById(
        ORDER_ID
    ).lean();

    if (previous) {

        console.log(

            "[OK] Tentativa anterior localizada:",

            previous.status
        );

        console.log("Novo POST de registro: BLOQUEADO");

        return previous;
    }

    const confirmation = await terminal.question(

        "\nConfirme no portal que a loja SHP-v2 e de teste " +

        "e que nao havera entrega fisica. " +

        "Digite TESTE para continuar: "
    );

    if (confirmation !== "TESTE") {

        console.log("Registro nao autorizado.");

        return null;
    }

    const phone = (

        await terminal.question(

            "Telefone de teste sob seu controle, com DDD: "
        )

    ).trim();

    assert.ok(

        /^[+\d ()-]+$/.test(phone),

        "Telefone invalido"
    );

    // Destino sintetico usado exclusivamente
    // para a loja ficticia de Bujari.

    const latitude =
        merchant.address.latitude + 0.009;

    const longitude =
        merchant.address.longitude;

    const quote = await client.createQuote({

        merchantId: MERCHANT_ID,

        latitude,

        longitude
    });

    console.log(

        "Frete de teste:",

        quote.feeInCents / 100
    );

    console.log(

        "Distancia em metros:",

        quote.distanceMeters
    );

    const register = createRegistrationTransport({

        getAccessToken:
            () => client.getAccessToken(),

        fetchImpl: async (url, options) => {

            assert.equal(

                url,

                BASE_URL +

                    "/shipping/v1.0/merchants/" +

                    MERCHANT_ID +

                    "/orders"
            );

            assert.equal(options.method, "POST");

            const response = await fetch(
                url,
                options
            );

            console.log(

                "Registro externo HTTP:",

                response.status
            );

            if (response.status !== 202) {

                try {

                    const data =
                        await response.clone().json();

                    console.log(

                        "Codigo do provedor:",

                        safeCode(data)
                    );

                } catch {

                    console.log("Resposta sem codigo.");
                }
            }

            return response;
        }
    });

    const service = await createIfoodDispatchService({

        connection,

        register,

        env
    });

    return service.dispatch({

        storeId: STORE_ID,

        merchantId: MERCHANT_ID,

        quote,

        preparationSeconds: 0,

        order: {

            orderId: ORDER_ID,

            status: "preparing",

            paymentStatus: "paid",

            stockReservationStatus: "consumed",

            deliveryFeeInCents:
                quote.feeInCents,

            serviceFeeInCents: 0,

            paidAmountInCents:
                1000 + quote.feeInCents,

            customer: {

                name: "Cliente Teste Eskimo",

                phone,

                address: {

                    street: "Rua de Teste",

                    number: "100",

                    neighborhood: "Bairro Teste",

                    city: "Bujari",

                    state: "AC",

                    zipCode: "12345678",

                    coordinates: {

                        latitude,

                        longitude
                    }
                }
            },

            items: [

                {

                    name: "Sorvete Teste",

                    quantity: 2,

                    unitPriceInCents: 500
                }
            ]
        }
    });
}

// =====================================
// CONSULTAR EVENTOS E PERSISTIR
// =====================================

async function inspectEvents(orderId) {

    const result = await request(

        "/events/v1.0/events:polling" +

            "?categories=ALL&excludeHeartbeat=true",

        {

            headers: {

                "x-polling-merchants":
                    MERCHANT_ID,

                excludeHeartbeat: "true"
            }
        }
    );

    console.log("\n=== EVENTOS IFOOD ===");

    console.log("HTTP:", result.status);

    if (result.status === 204) {

        console.log("Nenhum evento pendente.");

        return [];
    }

    if (!result.ok) {

        console.log(

            "Codigo:",

            safeCode(result.data)
        );

        return [];
    }

    assert.ok(Array.isArray(result.data));

    const events = result.data.filter(event =>

        event.merchantId === MERCHANT_ID &&

        event.orderId === orderId &&

        typeof event.id === "string" &&

        UUID_PATTERN.test(event.id)
    );

    const collection =
        connection.collection("ifoodapprovalevents");

    const acknowledged = new Map();

    for (const event of events) {

        await collection.updateOne(

            {
                _id: event.id
            },

            {

                $setOnInsert: {

                    merchantId: MERCHANT_ID,

                    orderId,

                    code: event.code,

                    fullCode: event.fullCode,

                    createdAt: event.createdAt,

                    storedAt: new Date()
                }
            },

            {
                upsert: true
            }
        );

        acknowledged.set(event.id, {

            id: event.id
        });
    }

    console.table(

        events.map(event => ({

            Codigo: event.code,

            Evento: event.fullCode,

            Data: event.createdAt
        }))
    );

    if (acknowledged.size > 0) {

        const result = await request(

            "/events/v1.0/events/acknowledgment",

            {

                method: "POST",

                body: [...acknowledged.values()]
            }
        );

        console.log(

            "Confirmacao dos eventos HTTP:",

            result.status
        );
    }

    console.log(

        "Eventos do pedido persistidos:",

        acknowledged.size
    );

    console.log(

        "Eventos de outros pedidos ignorados:",

        result.data.length - events.length
    );

    return events;
}

// =====================================
// CONSULTAR RASTREAMENTO
// =====================================

async function inspectTracking(orderId) {

    const result = await request(

        "/shipping/v1.0/orders/" +

            orderId +

            "/tracking"
    );

    console.log("\n=== RASTREAMENTO ===");

    console.log("HTTP:", result.status);

    if (result.status === 404) {

        console.log(

            "Rastreamento ainda indisponivel. " +

            "A designacao do entregador nao foi confirmada."
        );

        return;
    }

    if (!result.ok) {

        console.log(

            "Codigo:",

            safeCode(result.data)
        );

        return;
    }

    console.table({

        PrevisaoEntrega:
            result.data?.expectedDelivery,

        SegundosAteRetirada:
            result.data?.pickupEtaStart,

        SegundosAteEntrega:
            result.data?.deliveryEtaEnd,

        CoordenadasDisponiveis:

            Number.isFinite(result.data?.latitude) &&

            Number.isFinite(result.data?.longitude)
    });
}

// =====================================
// CANCELAMENTO CONTROLADO
// =====================================

async function inspectCancellation(orderId) {

    const collection =
        connection.collection("ifoodapprovalcancellations");

    const previous = await collection.findOne({

        _id: orderId
    });

    if (previous) {

        console.log(

            "\nCancelamento anteriormente solicitado:",

            previous.status
        );

        console.log("Novo envio: BLOQUEADO");

        return;
    }

    const result = await request(

        "/shipping/v1.0/orders/" +

            orderId +

            "/cancellationReasons"
    );

    console.log("\n=== MOTIVOS DE CANCELAMENTO ===");

    console.log("HTTP:", result.status);

    if (!result.ok || !Array.isArray(result.data)) {

        console.log(

            "Codigo:",

            safeCode(result.data)
        );

        return;
    }

    const reasons = result.data.filter(reason =>

        /^\d{1,9}$/.test(
            String(reason.cancelCodeId)
        )
    );

    console.table(

        reasons.map(reason => ({

            Codigo: reason.cancelCodeId,

            Descricao: reason.description
        }))
    );

    if (reasons.length === 0) {

        console.log("Nenhum motivo disponivel.");

        return;
    }

    const selected = await terminal.question(

        "Digite o codigo para cancelar o pedido de teste " +

        "ou ENTER para manter: "
    );

    if (!selected.trim()) {

        console.log("Cancelamento nao solicitado.");

        return;
    }

    assert.ok(

        reasons.some(reason =>

            String(reason.cancelCodeId) === selected.trim()
        ),

        "Codigo nao autorizado"
    );

    const confirmation = await terminal.question(

        "Digite CANCELAR para confirmar: "
    );

    if (confirmation !== "CANCELAR") {

        console.log("Cancelamento nao autorizado.");

        return;
    }

    // Registrar antes da chamada externa.
    // Impedir concorrencia e reenvio apos timeout.

    try {

        await collection.insertOne({

            _id: orderId,

            merchantId: MERCHANT_ID,

            cancellationCode:
                Number(selected),

            status: "dispatching",

            createdAt: new Date()
        });

    } catch (error) {

        if (error.code === 11000) {

            console.log("Cancelamento duplicado bloqueado.");

            return;
        }

        throw error;
    }

    try {

        const cancelled = await request(

            "/shipping/v1.0/orders/" +

                orderId +

                "/cancel",

            {

                method: "POST",

                body: {

                    reason: "Teste de integracao Eskimo",

                    cancellationCode:
                        Number(selected)
                }
            }
        );

        await collection.updateOne(

            {
                _id: orderId
            },

            {

                $set: {

                    status:

                        cancelled.status === 202

                            ? "requested"

                            : "needs_review",

                    providerHttpStatus:
                        cancelled.status
                }
            }
        );

        console.log(

            "Solicitacao de cancelamento HTTP:",

            cancelled.status
        );

        if (cancelled.status === 202) {

            console.log(

                "Cancelamento solicitado. " +

                "Aguardando confirmacao por evento."
            );

        } else {

            console.log(

                "Codigo:",

                safeCode(cancelled.data)
            );
        }

    } catch {

        await collection.updateOne(

            {
                _id: orderId
            },

            {

                $set: {

                    status: "needs_review"
                }
            }
        );

        console.log(

            "Resultado incerto. " +

            "Reenvio automatico bloqueado."
        );
    }
}

// =====================================
// EXECUCAO
// =====================================

async function main() {

    connection = await mongoose.createConnection(

        env.MONGODB_URI,

        {

            serverSelectionTimeoutMS: 5000
        }

    ).asPromise();

    validateDispatchEnvironment(
        connection,
        env
    );

    console.log("[OK] Banco de aprovacao confirmado");

    const merchant = await verifyMerchant();

    const Attempt =
        getIfoodDispatchAttemptModel(connection);

    await Attempt.createIndexes();

    const attempt = await registerOrder(
        merchant,
        Attempt
    );

    if (!attempt) {

        return;
    }

    console.log(

        "\nSituacao da solicitacao:",

        attempt.status
    );

    if (attempt.status !== "accepted") {

        console.log(

            "Motivo:",

            attempt.reviewReason || "PENDENTE"
        );

        console.log(

            "Nao sera realizada outra contratacao."
        );

        return;
    }

    assert.equal(attempt.merchantId, MERCHANT_ID);

    assert.ok(

        UUID_PATTERN.test(
            attempt.providerOrderId || ""
        )
    );

    console.log("[OK] Pedido externo identificado");

    console.log(

        "Identificador externo:",

        attempt.providerOrderId
    );

    console.log(

        "URL de rastreamento validada:",

        Boolean(attempt.trackingUrl)
    );

    const orderId =
        attempt.providerOrderId;

    const events = await inspectEvents(orderId);

    await inspectTracking(orderId);

    const terminalEvents = new Set([

        "CANCELLED",

        "CONCLUDED",

        "DELIVERED"
    ]);

    if (events.some(event =>

        terminalEvents.has(event.fullCode)

    )) {

        console.log(

            "Evento terminal recebido. " +

            "Cancelamento nao oferecido."
        );

    } else {

        await inspectCancellation(orderId);
    }

    console.log("\n=====================================");

    console.log("IFOOD.4B-4C - RESULTADO DO DIAGNOSTICO");

    console.log("=====================================");

    console.log("Registro externo: ACEITO");

    console.log("Identificador externo: PERSISTIDO");

    console.log("Banco de producao acessado: NAO");

    console.log("Mercado Pago acionado: NAO");

    console.log("Estoque comercial alterado: NAO");

    console.log("Uber Direct alterada: NAO");

    console.log("Credenciais exibidas: NAO");

    console.log("Registros de aprovacao: PRESERVADOS");
}

main().catch(error => {

    console.error(

        "[ERRO]",

        error.name,

        error.code || error.message
    );

    process.exitCode = 1;

}).finally(async () => {

    terminal.close();

    if (connection) {

        await connection.close();
    }
});
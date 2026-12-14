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

        requestId: response.headers.get("x-request-id"),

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

        _id: orderId,

        merchantId: MERCHANT_ID
    });

    if (

        !previous ||

        previous.status !== "needs_review" ||

        previous.providerHttpStatus !== 400 ||

        previous.correctedAttemptAt

    ) {

        console.log(

            "Nova tentativa nao autorizada."

        );

        return;
    }

    console.log(

        "[OK] Tentativa anterior HTTP 400 localizada"

    );

    // =================================
    // CONSULTAR MOTIVOS ATUALIZADOS
    // =================================

    const result = await request(

        "/shipping/v1.0/orders/" +

            orderId +

            "/cancellationReasons"
    );

    console.log("\n=== MOTIVOS DE CANCELAMENTO ===");

    console.log("HTTP:", result.status);

    if (result.status === 204) {

        console.log(

            "Pedido nao permite cancelamento."

        );

        return;
    }

    if (

        result.status !== 200 ||

        !Array.isArray(result.data)

    ) {

        console.log(

            "Consulta nao aprovada:",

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

    const selected = (

        await terminal.question(

            "Codigo do motivo de cancelamento " +

            "ou ENTER para sair: "
        )

    ).trim();

    if (!selected) {

        console.log("Cancelamento nao solicitado.");

        return;
    }

    assert.ok(

        reasons.some(reason =>

            String(reason.cancelCodeId) === selected
        ),

        "Motivo nao autorizado"
    );

    // =================================
    // PREPARAR CORPO CORRIGIDO
    // =================================

    const payload = {

        reason:
            "Teste de integracao Eskimo",

        cancellationCode:
            selected
    };

    assert.equal(

        typeof payload.cancellationCode,

        "string"
    );

    console.log(

        "\nTipo do cancellationCode:",

        typeof payload.cancellationCode
    );

    console.log(

        "Codigo selecionado:",

        payload.cancellationCode
    );

    const confirmation = await terminal.question(

        "Digite CANCELAR para confirmar a tentativa corrigida: "
    );

    if (confirmation !== "CANCELAR") {

        console.log("Operacao nao autorizada.");

        return;
    }

    // =================================
    // CHAVE DE IDEMPOTENCIA
    // =================================

    const idempotencyKey = crypto

        .createHash("sha256")

        .update(
            "eskimo-ifood-cancel-v2:" + orderId
        )

        .digest("hex");

    // =================================
    // PRESERVAR TENTATIVA ANTERIOR
    // =================================

    const claim = await collection.updateOne(

        {

            _id: orderId,

            merchantId: MERCHANT_ID,

            status: "needs_review",

            providerHttpStatus: 400,

            correctedAttemptAt: {

                $exists: false
            }
        },

        {

            $push: {

                previousAttempts: {

                    status: previous.status,

                    providerHttpStatus:
                        previous.providerHttpStatus,

                    cancellationCode:
                        previous.cancellationCode,

                    createdAt:
                        previous.createdAt || null,

                    archivedAt:
                        new Date()
                }
            },

            $set: {

                status: "dispatching",

                cancellationCode: selected,

                correctedAttemptAt:
                    new Date(),

                idempotencyKey
            },

            $unset: {

                providerHttpStatus: ""
            }
        }
    );

    if (claim.modifiedCount !== 1) {

        console.log(

            "Tentativa duplicada bloqueada."

        );

        return;
    }

    // =================================
    // SOLICITAR CANCELAMENTO UMA VEZ
    // =================================

    try {

        const cancelled = await request(

            "/shipping/v1.0/orders/" +

                orderId +

                "/cancel",

            {

                method: "POST",

                headers: {

                    "Idempotency-Key":
                        idempotencyKey
                },

                body: payload
            }
        );

        await collection.updateOne(

            {

                _id: orderId,

                merchantId: MERCHANT_ID,

                status: "dispatching",

                idempotencyKey
            },

            {

                $set: {

                    status:

                        cancelled.status === 202

                            ? "requested"

                            : "needs_review",

                    providerHttpStatus:
                        cancelled.status,

                    updatedAt:
                        new Date()
                }
            }
        );

        console.log(

            "\nSolicitacao de cancelamento HTTP:",

            cancelled.status
        );

        console.log(

            "RequestId:",

            cancelled.requestId || "NAO_INFORMADO"
        );

        if (cancelled.status === 202) {

            console.log(

                "[OK] Cancelamento aceito pelo iFood"

            );

            console.log(

                "Aguardando confirmacao definitiva por evento."

            );

        } else {

            console.log(

                "Codigo:",

                safeCode(cancelled.data)
            );

            // Diagnostico sem imprimir dados privados.

            const diagnostic = JSON.stringify(

                cancelled.data || {}
            );

            console.table({

                MencionaCancellationCode:

                    /cancellationCode/i.test(
                        diagnostic
                    ),

                MencionaString:

                    /\bstring\b/i.test(
                        diagnostic
                    ),

                MencionaNumber:

                    /\bnumber\b/i.test(
                        diagnostic
                    ),

                MencionaInteger:

                    /\binteger\b/i.test(
                        diagnostic
                    ),

                MencionaValidacao:

                    /validation|invalid|required/i.test(
                        diagnostic
                    )
            });

            console.log(

                "Nova tentativa automatica: BLOQUEADA"

            );
        }

    } catch {

        await collection.updateOne(

            {

                _id: orderId,

                merchantId: MERCHANT_ID,

                status: "dispatching",

                idempotencyKey
            },

            {

                $set: {

                    status: "needs_review",

                    updatedAt: new Date()
                }
            }
        );

        console.log(

            "Resultado incerto. Reenvio bloqueado."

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

    const attempt = await Attempt.findOne({

        _id: ORDER_ID,

        store: STORE_ID,

        merchantId: MERCHANT_ID,

        provider: "ifood",

        environment: "test"

    }).lean();

    assert.ok(

        attempt,

        "Pedido original nao localizado. Novo registro proibido."
    );

    console.log("[OK] Pedido original localizado");

    console.log("Novo registro externo: BLOQUEADO");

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

    await inspectEvents(orderId);

    const events = await connection

        .collection("ifoodapprovalevents")

        .find({

            merchantId: MERCHANT_ID,

            orderId

        })

        .sort({

            createdAt: 1,

            _id: 1
        })

        .toArray();

    console.log("\n=== HISTORICO COMPLETO ===");

    console.table(

        events.map(event => ({

            Codigo: event.code,

            Evento: event.fullCode,

            Data: event.createdAt
        }))
    );

    console.log(

        "Total de eventos persistidos:",

        events.length
    );

    await inspectTracking(orderId);

    const terminalEvents = new Set([

        "CANCELLED",

        "CONCLUDED",

        "DELIVERED"
    ]);

    if (events.some(event =>

        terminalEvents.has(event.fullCode) || event.code === "CAN" || event.code === "CON"

    )) {

        console.log(

            "Evento terminal recebido. " +

            "Cancelamento nao oferecido."
        );

    } else if (events.some(event =>

        event.fullCode === "CANCELLATION_REQUESTED"

    )) {

        console.log(

            "Cancelamento anteriormente solicitado."

        );

        console.log(

            "Aguardando confirmacao definitiva."

        );

    } else if (

        process.argv.includes("--cancel-test")

    ) {

        await inspectCancellation(orderId);

    } else {

        console.log(

            "Modo consulta. Cancelamento desabilitado."

        );
    }

    console.log("\n=====================================");

    console.log("IFOOD.4B-4C - RESULTADO DO DIAGNOSTICO");

    console.log("=====================================");

    console.log("Registro externo original: PRESERVADO");

    const cancellationRecord = await connection

        .collection("ifoodapprovalcancellations")

        .findOne({

            _id: orderId,

            merchantId: MERCHANT_ID
        });

    const cancelled = events.some(event =>

        event.fullCode === "CANCELLED" ||

        event.code === "CAN"
    );

    const completed = events.some(event =>

        event.fullCode === "CONCLUDED" ||

        event.fullCode === "DELIVERED"
    );

    console.table({

        PedidoExterno: orderId,

        NovosPedidosCriados: "NAO",

        CancelamentoSolicitado:

            Boolean(cancellationRecord),

        CancelamentoConfirmado:

            cancelled,

        EntregaConcluida:

            completed,

        EstadoDaSolicitacao:

            cancellationRecord?.status || "NAO_SOLICITADO",

        UltimoEvento:

            events.at(-1)?.fullCode || "SEM_EVENTOS"
    });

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
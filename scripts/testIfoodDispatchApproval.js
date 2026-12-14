"use strict";

const assert = require("node:assert/strict");

const mongoose = require("mongoose");

const {
    randomUUID
} = require("node:crypto");

const {

    DATABASE,

    URI,

    validateDispatchEnvironment

} = require("../services/ifood/ifoodDispatchEnvironment");

const {

    createIfoodDispatchService

} = require("../services/ifood/ifoodDispatchService");

const {

    createRegistrationTransport

} = require("../services/ifood/ifoodRegistrationTransport");

const {

    getIfoodDispatchAttemptModel

} = require("../models/ifoodDispatchAttempts");

const {

    TEST_MERCHANTS

} = require("../services/ifood/ifoodPolicy");

assert.equal(process.env.NODE_ENV, "development");

assert.equal(process.env.APPROVAL_DATABASE, DATABASE);

assert.equal(process.env.MONGODB_URI, URI);

assert.equal(process.env.IFOOD_ENV, "sandbox");

assert.equal(
    process.env.IFOOD_DELIVERY_TEST_ENABLED,
    "false"
);

// Nenhuma chamada HTTP externa permitida.

global.fetch = async () => {

    throw new Error(
        "Integracao externa proibida neste teste"
    );
};

const storeId =
    new mongoose.Types.ObjectId().toString();

const fixtureIds = [];

let calls = 0;

let checks = 0;

let simulateFailure = false;

function success(message) {

    checks++;

    console.log("[OK]", message);
}

function fixture() {

    const orderId =
        new mongoose.Types.ObjectId().toString();

    fixtureIds.push(orderId);

    return {

        storeId,

        merchantId: TEST_MERCHANTS[0],

        quote: {

            provider: "ifood",

            environment: "test",

            merchantId: TEST_MERCHANTS[0],

            quoteId: randomUUID(),

            currency: "BRL",

            feeInCents: 1299,

            expiresAt:
                new Date(Date.now() + 600000)
                    .toISOString(),

            coordinates: {

                latitude: -9.81,

                longitude: -67.94
            }
        },

        order: {

            orderId,

            paymentStatus: "paid",

            stockReservationStatus: "consumed",

            status: "preparing",

            deliveryFeeInCents: 1299,

            serviceFeeInCents: 0,

            paidAmountInCents: 2299,

            customer: {

                name: "Cliente Simulado",

                phone: "21999999999",

                address: {

                    street: "Rua Teste",

                    number: "100",

                    neighborhood: "Bairro Teste",

                    city: "Bujari",

                    state: "AC",

                    zipCode: "12345-678",

                    coordinates: {

                        latitude: -9.81,

                        longitude: -67.94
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
    };
}

async function main() {

    const connection =
        await mongoose.createConnection(

            URI,

            {
                serverSelectionTimeoutMS: 5000
            }

        ).asPromise();

    let Attempt;

    try {

        validateDispatchEnvironment(connection);

        Attempt =
            getIfoodDispatchAttemptModel(connection);

        const register =
            createRegistrationTransport({

                getAccessToken:
                    async () => "fixture-token",

                fetchImpl: async () => {

                    calls++;

                    if (simulateFailure) {

                        throw new Error(
                            "Timeout simulado"
                        );
                    }

                    await new Promise(resolve =>
                        setTimeout(resolve, 150)
                    );

                    const id = randomUUID();

                    return {

                        status: 202,

                        async json() {

                            return {

                                id,

                                trackingUrl:

                                    "https://meupedido.ifood.com.br/" +

                                    id
                            };
                        }
                    };
                }
            });

        const service =
            await createIfoodDispatchService({

                connection,

                register
            });

        success(
            "Banco de aprovacao e indices confirmados"
        );

        // =================================
        // CONCORRENCIA REAL
        // =================================

        const first = fixture();

        await Promise.all([

            service.dispatch(first),

            service.dispatch(first),

            service.dispatch(first)
        ]);

        assert.equal(calls, 1);

        success(
            "Tres solicitacoes simultaneas geraram apenas um envio"
        );

        const stored =
            await Attempt.findById(
                first.order.orderId
            ).lean();

        assert.equal(stored.status, "accepted");

        assert.ok(stored.providerOrderId);

        assert.equal(stored.providerHttpStatus, 202);

        success(
            "Identificador externo persistido"
        );

        assert.ok(stored.trackingUrl);

        success(
            "URL oficial de rastreamento persistida"
        );

        // =================================
        // NOVA SOLICITACAO DO MESMO PEDIDO
        // =================================

        const duplicate =
            await service.dispatch(first);

        assert.equal(calls, 1);

        assert.equal(

            duplicate.providerOrderId,

            stored.providerOrderId
        );

        success(
            "Pedido repetido nao contrata novamente"
        );

        // =================================
        // REUTILIZACAO DE COTACAO
        // =================================

        const second = fixture();

        second.quote = first.quote;

        await assert.rejects(

            service.dispatch(second),

            error =>

                error.code ===
                    "IFOOD_DISPATCH_CONFLICT"
        );

        assert.equal(calls, 1);

        success(
            "Cotacao reutilizada em outro pedido bloqueada"
        );

        // =================================
        // NOVA COTACAO PARA PEDIDO EXISTENTE
        // =================================

        const newQuote = {

            ...first,

            quote: {

                ...first.quote,

                quoteId: randomUUID()
            }
        };

        await assert.rejects(

            service.dispatch(newQuote),

            error =>

                error.code ===
                    "IFOOD_DISPATCH_CONFLICT"
        );

        assert.equal(calls, 1);

        success(
            "Nova cotacao nao duplica pedido contratado"
        );

        // =================================
        // FALHA INCERTA DE COMUNICACAO
        // =================================

        simulateFailure = true;

        const third = fixture();

        const uncertain =
            await service.dispatch(third);

        assert.equal(

            uncertain.status,

            "needs_review"
        );

        assert.equal(calls, 2);

        success(
            "Falha incerta encaminhada para analise"
        );

        simulateFailure = false;

        const retry =
            await service.dispatch(third);

        assert.equal(

            retry.status,

            "needs_review"
        );

        assert.equal(calls, 2);

        success(
            "Timeout nao permite contratacao duplicada"
        );

        // =================================
        // PAGAMENTO E ESTOQUE
        // =================================

        const unpaid = fixture();

        unpaid.order.paymentStatus = "pending";

        await assert.rejects(

            service.dispatch(unpaid),

            error =>

                error.code ===
                    "IFOOD_ORDER_NOT_READY"
        );

        assert.equal(calls, 2);

        success(
            "Pedido nao pago bloqueado antes do envio"
        );

        const reserved = fixture();

        reserved.order.stockReservationStatus =
            "reserved";

        await assert.rejects(

            service.dispatch(reserved),

            error =>

                error.code ===
                    "IFOOD_ORDER_NOT_READY"
        );

        assert.equal(calls, 2);

        success(
            "Estoque nao consumido bloqueia envio"
        );

        // =================================
        // PROTECAO DO AMBIENTE
        // =================================

        assert.throws(

            () => validateDispatchEnvironment(

                connection,

                {

                    ...process.env,

                    IFOOD_ENV: "production"
                }
            )
        );

        success(
            "Ambiente de producao bloqueado"
        );

        assert.equal(

            await Attempt.countDocuments({

                _id: { $in: fixtureIds },

                store: storeId
            }),

            2
        );

        success(
            "Somente duas tentativas legitimas persistidas"
        );

    } finally {

        if (Attempt) {

            validateDispatchEnvironment(connection);

            await Attempt.deleteMany({

                _id: {

                    $in: fixtureIds
                },

                store: storeId
            });

            assert.equal(

                await Attempt.countDocuments({

                    _id: {

                        $in: fixtureIds
                    },

                    store: storeId
                }),

                0
            );
        }

        await connection.close();
    }

    success("Registros exclusivos do teste removidos");

    console.log("\n=====================================");

    console.log("IFOOD.3B - PERSISTENCIA APROVADA");

    console.log("=====================================");

    console.log("Validacoes integradas:", checks);

    console.log("Envios simulados:", calls);

    console.log("Entregadores reais solicitados: NAO");

    console.log("Banco de producao acessado: NAO");

    console.log("Pagamentos realizados: NAO");
}

main().catch(error => {

    console.error(

        "[ERRO]",

        error.name,

        error.code || error.message
    );

    process.exitCode = 1;
});

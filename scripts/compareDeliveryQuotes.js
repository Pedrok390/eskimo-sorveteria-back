"use strict";

require("dotenv").config({ quiet: true });

const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const {
    setTimeout: sleep
} = require("node:timers/promises");

const {
    URI,
    DATABASE,
    validateDispatchEnvironment
} = require(
    "../services/ifood/ifoodDispatchEnvironment"
);

const {
    createIfoodClient
} = require("../services/ifood/ifoodClient");

const {
    resolveDeliveryCoordinates
} = require(
    "../services/delivery/deliveryGeocoding"
);

const {
    SIMULATION_DISTANCES,
    distanceKm,
    createSyntheticDestination,
    summarizeQuote
} = require(
    "../services/delivery/deliverySimulation"
);

const {
    validateUberQuoteEnvironment
} = require(
    "../services/uber/uberQuotePolicy"
);

const TEST_MERCHANT =
    "75555c60-9ed3-466b-907f-d92962313af5";

function money(cents) {

    return Number.isSafeInteger(cents)
        ? (cents / 100).toLocaleString("pt-BR", {
            style: "currency",
            currency: "BRL"
        })
        : "Indisponivel";
}

function safeError(error) {

    return typeof error?.code === "string" &&
        /^[A-Za-z0-9_-]{1,80}$/.test(error.code)

        ? error.code
        : "CONSULTA_INDISPONIVEL";
}

async function main() {

    // Configuracao exclusiva deste processo.
    // Nao altera o arquivo .env.

    Object.assign(process.env, {
        NODE_ENV: "development",
        APPROVAL_DATABASE: DATABASE,
        MONGODB_URI: URI,
        IFOOD_ENV: "sandbox",
        IFOOD_DELIVERY_TEST_ENABLED: "false",
        UBER_DELIVERY_TEST_ENABLED: "false",
        UBER_ENV: "sandbox"
    });

    await mongoose.connect(URI, {
        serverSelectionTimeoutMS: 5000
    });

    try {

        validateDispatchEnvironment(
            mongoose.connection,
            process.env
        );

        const client = createIfoodClient();

        const merchant = await client.getMerchant(
            TEST_MERCHANT
        );

        assert.equal(merchant.id, TEST_MERCHANT);

        assert.equal(
            merchant.name,
            "Teste - ESKIMO COMERC-SHP-v2"
        );

        assert.equal(merchant.status, "DISABLED");

        async function quoteDistance(kilometers) {

            const result = await client.createQuote({
                merchantId: TEST_MERCHANT,

                ...createSyntheticDestination(
                    kilometers
                )
            });

            await sleep(500);

            return summarizeQuote(result);
        }

        // =====================================
        // TABELA DE DISTANCIAS SIMULADAS
        // =====================================

        const scenarios = [];

        for (const kilometers of SIMULATION_DISTANCES) {

            try {

                const quote =
                    await quoteDistance(kilometers);

                scenarios.push({
                    LinhaRetaKm: kilometers,

                    TrajetoSimuladoKm:
                        quote.distanceMeters === null
                            ? null
                            : quote.distanceMeters / 1000,

                    FreteIfood: money(
                        quote.feeInCents
                    ),

                    PrazoMinutos:
                        quote.durationMinutes,

                    Situacao: "Cotado"
                });

            } catch (error) {

                scenarios.push({
                    LinhaRetaKm: kilometers,
                    Situacao: safeError(error)
                });

                await sleep(1000);
            }
        }

        console.log(
            "\n=== TABELA DE FRETES IFOOD - TESTE ==="
        );

        console.table(scenarios);

        // =====================================
        // COMPARAR ENDERECOS CADASTRADOS
        // =====================================

        if (!process.argv.includes("--addresses")) {

            console.log(
                "Comparacao de enderecos nao solicitada."
            );

            return;
        }

        validateUberQuoteEnvironment(process.env);

        const storeId =
            process.env.MP_TEST_STORE_ID;

        const buyerId =
            process.env.MP_TEST_BUYER_CLIENT_ID;

        assert.match(
            storeId || "",
            /^[a-f0-9]{24}$/i
        );

        assert.match(
            buyerId || "",
            /^[a-f0-9]{24}$/i
        );

        const Store = require("../models/stores");

        const store = await Store.findOne({
            _id: storeId,
            active: true
        }).lean();

        assert.ok(
            store,
            "Loja de aprovacao nao encontrada"
        );

        const buyer = await mongoose.connection
            .collection("clients")
            .findOne(
                {
                    _id: new mongoose.Types.ObjectId(
                        buyerId
                    ),
                    active: true
                },
                {
                    projection: {
                        addresses: 1
                    }
                }
            );

        assert.ok(
            buyer,
            "Comprador de teste nao encontrado"
        );

        const {
            createUberQuote
        } = require("../services/uber/uberQuotes");

        const origin =
            await resolveDeliveryCoordinates({
                address: store.address
            });

        const comparisons = [];

        const addresses =
            (buyer.addresses || []).slice(0, 5);

        for (const [index, address] of addresses.entries()) {

            const row = {
                Endereco: "Endereco " + (index + 1)
            };

            let destination;

            try {

                destination =
                    await resolveDeliveryCoordinates({
                        address
                    });

                const kilometers = distanceKm(
                    origin,
                    destination
                );

                row.LinhaRetaKm =
                    Number(kilometers.toFixed(2));

                if (kilometers > 0 && kilometers <= 10) {

                    const quote =
                        await quoteDistance(kilometers);

                    row.IfoodSimulado = money(
                        quote.feeInCents
                    );

                    row.TrajetoIfoodKm =
                        quote.distanceMeters === null
                            ? null
                            : quote.distanceMeters / 1000;

                    row.PrazoIfoodMin =
                        quote.durationMinutes;

                    row.IfoodCentavos =
                        quote.feeInCents;

                } else {

                    row.IfoodSimulado =
                        "Fora da faixa de simulacao";
                }

            } catch (error) {

                row.IfoodSimulado =
                    safeError(error);
            }

            try {

                // Enviar somente dados necessarios
                // para cotacao de entrega.

                const quote =
                    await createUberQuote({
                        storeId,

                        dropoffAddress: {
                            street: address.street,
                            number: address.number,
                            city: address.city,
                            state: address.state,
                            zipCode: address.zipCode,
                            neighborhood: address.neighborhood
                        }
                    });

                row.UberSandbox =
                    money(quote.feeInCents);

                row.PrazoUberMin =
                    quote.durationMinutes;

                if (
                    Number.isSafeInteger(
                        row.IfoodCentavos
                    )
                ) {
                    row.DiferencaUberMenosIfood =
                        money(
                            quote.feeInCents -
                            row.IfoodCentavos
                        );
                }

            } catch (error) {

                row.UberSandbox =
                    safeError(error);
            }

            delete row.IfoodCentavos;

            comparisons.push(row);

            await sleep(500);
        }

        console.log(
            "\n=== COMPARACAO EXPERIMENTAL ==="
        );

        console.table(comparisons);

    } finally {

        await mongoose.disconnect();

        console.log(
            "\nTarifas comerciais confirmadas: NAO"
        );

        console.log(
            "Pedidos criados: NAO"
        );

        console.log(
            "Pagamentos realizados: NAO"
        );

        console.log(
            "Entregadores solicitados: NAO"
        );

        console.log(
            "Enderecos reais enviados ao iFood: NAO"
        );
    }
}

main().catch(error => {

    console.error(
        "[ERRO]",
        safeError(error)
    );

    process.exitCode = 1;
});

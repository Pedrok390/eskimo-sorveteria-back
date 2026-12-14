"use strict";

require("dotenv").config({
    quiet: true
});

const assert = require("node:assert/strict");

const {

    createIfoodClient

} = require("../services/ifood/ifoodClient");

const {

    TEST_MERCHANTS

} = require("../services/ifood/ifoodPolicy");

async function main() {

    const client = createIfoodClient();

    await client.getAccessToken();

    console.log("[OK] Autenticacao real");

    const merchants =
        await client.listMerchants();

    const merchantId =
        TEST_MERCHANTS[0];

    const merchant = merchants.find(item =>

        item.id === merchantId &&

        /^Teste.*SHP/i.test(item.name || "")
    );

    assert.ok(

        merchant,

        "Merchant de teste nao autorizado"
    );

    console.log("[OK] Merchant SHP-v2 autorizado");

    const details =
        await client.getMerchant(merchantId);

    const address =
        details.address || {};

    assert.ok(
        Number.isFinite(address.latitude)
    );

    assert.ok(
        Number.isFinite(address.longitude)
    );

    console.log("[OK] Coordenadas de teste identificadas");

    console.log(
        "Status cadastral:",
        details.status
    );

    const result = await client.createQuote({

        merchantId,

        latitude:
            address.latitude + 0.009,

        longitude:
            address.longitude
    });

    console.table({

        Prestador:
            result.provider,

        Ambiente:
            result.environment,

        DistanciaMetros:
            result.distanceMeters,

        FreteReais:
            result.feeInCents / 100,

        FreteCentavos:
            result.feeInCents,

        PrazoMinSegundos:
            result.deliveryTimeMinSeconds,

        PrazoMaxSegundos:
            result.deliveryTimeMaxSeconds,

        Validade:
            result.expiresAt
    });

    console.log("\nIFOOD.2B - COTACAO REAL DE TESTE APROVADA");

    console.log("Pedidos criados: NAO");

    console.log("Entregadores solicitados: NAO");

    console.log("Pagamentos realizados: NAO");

    console.log("MongoDB acessado: NAO");

    console.log("Credenciais exibidas: NAO");
}

main().catch(error => {

    console.error(

        "[ERRO]",

        {

            name: error.name,

            code: error.code || null,

            providerStatus:
                error.providerStatus || null
        }
    );

    process.exitCode = 1;
});


require("dotenv").config({
    quiet: true
});

const mongoose = require("mongoose");

mongoose.set("autoIndex", false);

mongoose.set("autoCreate", false);

const {
    validateFullRefund
} = require(
    "../services/payments/paymentRefundService"
);

// =====================================
// VALIDAR CONFIGURAÇÃO
// =====================================

function validateConfiguration() {

    if (

        process.env.NODE_ENV === "production" ||

        process.env.PAYMENTS_V2_ENABLED !== "true" ||

        !process.env.MONGODB_URI ||

        !process.env.MP_TEST_ACCESS_TOKEN ||

        !process.env.MP_TEST_MERCHANT_ACCOUNT ||

        !mongoose.isValidObjectId(
            process.env.MP_TEST_STORE_ID
        )

    ) {

        throw new Error(
            "Ambiente de teste não configurado"
        );
    }
}

// =====================================
// FORMATAR VALOR
// =====================================

function formatMoney(amountInCents) {

    return (
        amountInCents / 100
    ).toLocaleString(

        "pt-BR",

        {
            style: "currency",
            currency: "BRL"
        }

    );
}

// =====================================
// EXECUTAR VALIDAÇÃO
// =====================================

async function main() {

    try {

        validateConfiguration();

        const orderId =
            process.argv[2];

        if (
            !mongoose.isValidObjectId(orderId)
        ) {

            throw new Error(

                "Informe o ID completo do pedido.\n" +

                "Exemplo:\n" +

                "node scripts/testRefundEligibility.js ID_PEDIDO"

            );
        }

        await mongoose.connect(
            process.env.MONGODB_URI
        );

        console.log(
            "\n=== VALIDAÇÃO DE REEMBOLSO ===\n"
        );

        console.log(
            "Banco:",
            mongoose.connection.name
        );

        console.log(
            "Ambiente: TESTE"
        );

        console.log(
            "Modo: SOMENTE CONSULTA\n"
        );

        const result =
            await validateFullRefund({

                orderId,

                storeId:
                    process.env.MP_TEST_STORE_ID

            });

        console.log(
            "[OK] Pedido localizado"
        );

        console.log(
            "[OK] Estoque validado"
        );

        console.log(
            "[OK] Nenhuma entrega contratada"
        );

        console.log(
            "[OK] Pagamento Pix validado"
        );

        console.log(
            "[OK] Mercado Pago consultado"
        );

        console.log(
            "\n=== RESULTADO ===\n"
        );

        console.table({

            pedido:
                result.orderId,

            pagamento:
                result.paymentId,

            ambiente:
                result.environment,

            provedor:
                result.provider,

            status:
                result.providerStatus,

            valor:
                formatMoney(
                    result.amountInCents
                ),

            elegivel:
                result.eligible ? "SIM" : "NÃO"

        });

        console.log(
            "\nNenhum reembolso foi realizado."
        );

        console.log(
            "Nenhum pedido ou estoque foi alterado."
        );

    } catch (error) {

        console.error(

            "\n[BLOQUEADO]",

            error.statusCode === 502
                ? "Não foi possível consultar o Mercado Pago"
                : error.message

        );

        process.exitCode = 1;

    } finally {

        await mongoose.disconnect();

    }
}

main();

const { isApprovalDatabaseName, isApprovalEnvironment } = require("../../config/environment");

const { normalizeFactoryEmail } = require("./emailSettings");

function factoryOrderEmailDeliveryPolicy() {

    // Permitir envio real no ambiente local
    // quando explicitamente habilitado.

    if (

        factoryRealEmailTestEnvironment() &&

        process.env.FACTORY_ORDER_EMAIL_ENABLED === "true"

    ) {

        const mongoose = require("mongoose");

        if (

            process.env.FACTORY_ORDER_EMAIL_DATABASE !==
                mongoose.connection.name ||

            !process.env.RESEND_API_KEY

        ) {

            return {
                mode: "disabled",
                from: ""
            };
        }

        try {

            const from = normalizeFactoryEmail(

                process.env.FACTORY_ORDER_EMAIL_FROM || ""
            );

            if (!from) {

                return {
                    mode: "disabled",
                    from: ""
                };
            }

            return {

                mode: "live",

                from
            };

        } catch {

            return {
                mode: "disabled",
                from: ""
            };
        }
    }



    const mongoose =
        require("mongoose");

    const database =
        mongoose.connection.name || "";

    const host =
        mongoose.connection.host || "";

    const disabled = {
        mode: "disabled",
        from: ""
    };

    if (mongoose.connection.readyState !== 1) {
        return disabled;
    }

    // O banco de testes jamais pode
    // realizar chamadas reais ao Resend.

    if (isApprovalDatabaseName(database)) {

        if (

            factoryRealEmailTestEnvironment()

        ) {

            return {

                mode: "simulation",

                from: "simulacao@example.com"
            };
        }

        return disabled;
    }

    // Proteger outros bancos de testes.

    if (
        /test|approval|sandbox|development|dev/i
            .test(database)
    ) {

        return disabled;
    }

    // Todas as condições abaixo precisam
    // ser atendidas para liberar produção.

    if (

        process.env.PDV_TEST_ENABLED !== "false" ||

        process.env.FACTORY_ORDER_EMAIL_ENABLED !==
            "true" ||

        !database ||

        process.env.FACTORY_ORDER_EMAIL_DATABASE !==
            database ||

        !process.env.RESEND_API_KEY

    ) {

        return disabled;
    }

    try {

        const from =
            normalizeFactoryEmail(

                process.env.FACTORY_ORDER_EMAIL_FROM ||
                ""
            );

        if (!from) {
            return disabled;
        }

        return {
            mode: "live",
            from
        };

    } catch {

        return disabled;
    }
}

function factoryRealEmailTestEnvironment() {
    const mongoose = require("mongoose");
    return isApprovalEnvironment(mongoose.connection);
}

module.exports = { factoryOrderEmailDeliveryPolicy, factoryRealEmailTestEnvironment };


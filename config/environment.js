"use strict";

const LOCAL_HOSTS = new Set([
    "127.0.0.1",
    "localhost",
    "::1"
]);

const TEST_DATABASE_PATTERN =
    /test|approval|sandbox|development|dev/i;

function isEnabled(name, env = process.env) {
    return env[name] === "true";
}

function isProduction(env = process.env) {
    return env.NODE_ENV === "production";
}

function getApprovalDatabase(env = process.env) {

    const database =
        String(env.APPROVAL_DATABASE || "").trim();

    if (
        !database ||
        !TEST_DATABASE_PATTERN.test(database)
    ) {
        return null;
    }

    return database;
}

function isApprovalDatabaseName(name, env = process.env) {

    const expected = getApprovalDatabase(env);

    return Boolean(
        expected &&
        name === expected
    );
}


// =====================================
// CONFIGURACAO FISCAL DE APROVACAO
// =====================================

const FISCAL_APPROVAL_DATABASE =
    "eskimo_approval_test";

const FISCAL_APPROVAL_URI =
    "mongodb://127.0.0.1:27017/eskimo_approval_test";

function isFiscalApprovalConfiguration(
    env = process.env
) {

    return Boolean(

        env &&

        env.NODE_ENV === "development" &&

        env.FISCAL_CERTIFICATE_TEST_ENABLED === "true" &&

        env.APPROVAL_DATABASE ===
            FISCAL_APPROVAL_DATABASE &&

        env.MONGODB_URI ===
            FISCAL_APPROVAL_URI &&

        env.NODE_TLS_REJECT_UNAUTHORIZED !== "0"
    );
}

function isApprovalEnvironment(
    connection,
    flag = "PDV_TEST_ENABLED",
    env = process.env
) {

    if (

        flag === "FISCAL_CERTIFICATE_TEST_ENABLED" &&

        !isFiscalApprovalConfiguration(env)

    ) {

        return false;
    }

    return Boolean(

        !isProduction(env) &&
        isEnabled(flag, env) &&
        connection?.readyState === 1 &&
        isApprovalDatabaseName(connection.name, env) &&
        LOCAL_HOSTS.has(connection.host)
    );
}

function isLiveBusinessDatabase(
    connection,
    env = process.env
) {

    const database = connection?.name || "";

    return Boolean(
        connection?.readyState === 1 &&
        database &&
        env.PDV_TEST_ENABLED === "false" &&
        !isApprovalDatabaseName(database, env) &&
        !TEST_DATABASE_PATTERN.test(database)
    );
}

function normalizeOrigin(value) {

    const url = new URL(value);

    if (
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        url.pathname !== "/"
    ) {
        throw new Error("Origem HTTP invalida");
    }

    return url.origin;
}

function getAllowedOrigins(
    service = "api",
    env = process.env
) {

    const localOrigins = isProduction(env)
        ? []
        : String(
            env.DEV_CORS_ORIGINS ??
            "http://localhost:5173,http://localhost:5174"
        ).split(",");

    const configured = service === "management"
        ? [env.ADMIN_URL]
        : [env.FRONTEND_URL, env.ADMIN_URL];

    return [...new Set(
        [...localOrigins, ...configured]
            .map(value => String(value || "").trim())
            .filter(Boolean)
            .map(normalizeOrigin)
    )];
}

function getPort(env = process.env) {

    const port = Number(env.PORT || 3000);

    if (
        !Number.isInteger(port) ||
        port < 1 ||
        port > 65535
    ) {
        throw new Error("PORT invalida");
    }

    return port;
}

function validateStartup(
    env = process.env,
    MongoClient
) {

    if (!env.MONGODB_URI) {
        throw new Error("MONGODB_URI nao configurada");
    }

    if (!env.JWT_SECRET?.trim()) {
        throw new Error("JWT_SECRET nao configurada");
    }

    const flags = [
        "LALAMOVE_CHECKOUT_PAYMENT_ENABLED",
        "LALAMOVE_MP_TEST_CONFIRMED",
        "PDV_TEST_ENABLED",
        "FISCAL_CERTIFICATE_TEST_ENABLED",
        "FACTORY_ORDER_EMAIL_ENABLED",
        "FACTORY_ORDER_EMAIL_STATUS_ENABLED",

        "EMPLOYEE_EMAIL_ENABLED"
    ];

    for (const flag of flags) {

        if (
            env[flag] !== undefined &&
            !["true", "false"].includes(env[flag])
        ) {
            throw new Error("Flag invalida: " + flag);
        }
    }

    if (

        env.LALAMOVE_CHECKOUT_PAYMENT_ENABLED === "true"

    ) {

        const {

            validateEnvironment

        } = require(
            "../services/lalamove/lalamovePolicy"
        );

        validateEnvironment(env);

        if (

            env.NODE_ENV !== "development" ||

            env.APPROVAL_DATABASE !== "eskimo_approval_test" ||

            env.MONGODB_URI !==
                "mongodb://127.0.0.1:27017/eskimo_approval_test" ||

            env.PAYMENTS_V2_ENABLED !== "true" ||

            env.LALAMOVE_CHECKOUT_PREVIEW_ENABLED !== "false" ||

            env.LALAMOVE_SANDBOX_DISPATCH_ENABLED !== "false" ||

            env.LALAMOVE_MP_TEST_CONFIRMED !== "true" ||

            env.NODE_TLS_REJECT_UNAUTHORIZED === "0" ||

            !/^[a-f0-9]{24}$/i.test(
                env.MP_TEST_STORE_ID || ""
            ) ||

            !/^[a-f0-9]{24}$/i.test(
                env.MP_TEST_BUYER_CLIENT_ID || ""
            ) ||

            !env.MP_TEST_ACCESS_TOKEN ||

            !env.MP_TEST_MERCHANT_ACCOUNT ||

            !env.MP_TEST_WEBHOOK_SECRET ||

            !/^\d+$/.test(
                env.MP_TEST_COLLECTOR_ID || ""
            )

        ) {

            throw new Error(
                "Checkout Lalamove restrito a homologacao local."
            );
        }
    }

    const testEnabled =
        isEnabled("PDV_TEST_ENABLED", env) ||
        isEnabled("FISCAL_CERTIFICATE_TEST_ENABLED", env);

    if (isProduction(env) && testEnabled) {
        throw new Error(
            "Funcoes de aprovacao proibidas em producao"
        );
    }

    if (

        isEnabled(
            "FISCAL_CERTIFICATE_TEST_ENABLED",
            env
        ) &&

        !isFiscalApprovalConfiguration(env)

    ) {

        throw new Error(
            "Configuracao fiscal de aprovacao invalida"
        );
    }

    if (testEnabled && !getApprovalDatabase(env)) {
        throw new Error(
            "APPROVAL_DATABASE deve identificar um banco de teste"
        );
    }

    if (isProduction(env)) {

        if (!env.FRONTEND_URL || !env.ADMIN_URL) {
            throw new Error(
                "FRONTEND_URL e ADMIN_URL obrigatorias em producao"
            );
        }
    }

    // O construtor apenas interpreta a URI.
    // Nao abre conexao com o banco.

    if (MongoClient) {

        let options;

        try {
            options = new MongoClient(
                env.MONGODB_URI
            ).options;
        } catch {
            throw new Error("MONGODB_URI invalida");
        }

        if (testEnabled) {

            if (
                options.dbName !== getApprovalDatabase(env)
            ) {
                throw new Error(
                    "Banco da URI diferente do banco de aprovacao"
                );
            }

            const hosts = options.hosts || [];

            if (
                !hosts.length ||
                hosts.some(host => !LOCAL_HOSTS.has(host.host))
            ) {
                throw new Error(
                    "Banco de aprovacao deve permanecer local"
                );
            }
        }

        if (
            isProduction(env) &&
            (
                isApprovalDatabaseName(options.dbName, env) ||
                TEST_DATABASE_PATTERN.test(options.dbName || "")
            )
        ) {
            throw new Error(
                "Banco de teste proibido em producao"
            );
        }
    }

    return {
        port: getPort(env),
        allowedOrigins: getAllowedOrigins("api", env)
    };
}

module.exports = {

    isFiscalApprovalConfiguration,
    isEnabled,
    isProduction,
    getApprovalDatabase,
    isApprovalDatabaseName,
    isApprovalEnvironment,
    isLiveBusinessDatabase,
    getAllowedOrigins,
    getPort,
    validateStartup
};

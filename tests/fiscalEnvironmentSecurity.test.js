"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {

    isFiscalApprovalConfiguration,

    isApprovalEnvironment,

    validateStartup

} = require("../config/environment");

const {

    runAcbrHealthCheck

} = require("../services/fiscal/acbrProcess");

const FLAG =
    "FISCAL_CERTIFICATE_TEST_ENABLED";

// =====================================
// FIXTURES
// =====================================

function environment(changes = {}) {

    return {

        NODE_ENV: "development",

        JWT_SECRET: "FICTITIOUS_TEST_SECRET",

        FISCAL_CERTIFICATE_TEST_ENABLED: "true",

        PDV_TEST_ENABLED: "true",

        APPROVAL_DATABASE:
            "eskimo_approval_test",

        MONGODB_URI:
            "mongodb://127.0.0.1:27017/eskimo_approval_test",

        ...changes
    };
}

function connection(changes = {}) {

    return {

        readyState: 1,

        name: "eskimo_approval_test",

        host: "127.0.0.1",

        ...changes
    };
}

// =====================================
// CONFIGURACAO AUTORIZADA
// =====================================

test("Configuracao fiscal local autorizada", () => {

    const env = environment();

    assert.equal(

        isFiscalApprovalConfiguration(env),

        true
    );

    assert.equal(

        isApprovalEnvironment(
            connection(),
            FLAG,
            env
        ),

        true
    );

    assert.doesNotThrow(

        () => validateStartup(env)
    );
});

// =====================================
// AMBIENTES INVALIDOS
// =====================================

test("Ambientes diferentes de development bloqueados", () => {

    for (const NODE_ENV of [

        undefined,

        "production",

        "staging",

        "test",

        "DEVELOPMENT"

    ]) {

        assert.equal(

            isFiscalApprovalConfiguration(
                environment({ NODE_ENV })
            ),

            false
        );
    }
});

// =====================================
// FLAG FISCAL
// =====================================

test("Flag fiscal precisa estar explicitamente habilitada", () => {

    for (const value of [

        undefined,

        "",

        "false",

        "TRUE",

        "1"

    ]) {

        const env = environment({

            FISCAL_CERTIFICATE_TEST_ENABLED:
                value
        });

        assert.equal(

            isFiscalApprovalConfiguration(env),

            false
        );
    }
});

// =====================================
// BANCO EXCLUSIVO
// =====================================

test("Outro banco de teste nao autoriza operacoes fiscais", () => {

    const env = environment({

        APPROVAL_DATABASE:
            "another_approval_test",

        MONGODB_URI:
            "mongodb://127.0.0.1:27017/another_approval_test"
    });

    assert.equal(

        isFiscalApprovalConfiguration(env),

        false
    );

    assert.throws(

        () => validateStartup(env),

        /Configuracao fiscal de aprovacao invalida/
    );
});

// =====================================
// URI EXCLUSIVA
// =====================================

test("URI fiscal ausente remota ou divergente bloqueada", () => {

    for (const MONGODB_URI of [

        undefined,

        "",

        "mongodb://example.invalid:27017/eskimo_approval_test",

        "mongodb://127.0.0.1:27017/eskimo_live",

        "mongodb://127.0.0.1:27018/eskimo_approval_test",

        "mongodb://127.0.0.1:27017/eskimo_approval_test?replicaSet=rs0"

    ]) {

        const env =
            environment({ MONGODB_URI });

        assert.equal(

            isFiscalApprovalConfiguration(env),

            false
        );

        assert.throws(

            () => validateStartup(env),

            /Configuracao fiscal de aprovacao invalida|MONGODB_URI nao configurada/
        );
    }
});

// =====================================
// VALIDACAO TLS
// =====================================

test("Desativacao da validacao TLS bloqueia configuracao fiscal", () => {

    const env = environment({

        NODE_TLS_REJECT_UNAUTHORIZED: "0"
    });

    assert.equal(

        isFiscalApprovalConfiguration(env),

        false
    );

    assert.equal(

        isApprovalEnvironment(

            connection(),

            FLAG,

            env
        ),

        false
    );

    assert.throws(

        () => validateStartup(env),

        /Configuracao fiscal de aprovacao invalida/
    );
});

// =====================================
// CONEXAO DIVERGENTE
// =====================================

test("Conexao fiscal divergente permanece bloqueada", () => {

    for (const changes of [

        { readyState: 0 },

        { name: "eskimo_live" },

        { host: "example.invalid" }

    ]) {

        assert.equal(

            isApprovalEnvironment(

                connection(changes),

                FLAG,

                environment()
            ),

            false
        );
    }
});

// =====================================
// BLOQUEIO DE PRODUCAO
// =====================================

test("Configuracao de producao com flag fiscal rejeitada", () => {

    assert.throws(

        () => validateStartup(

            environment({

                NODE_ENV: "production"
            })
        ),

        /Funcoes de aprovacao proibidas em producao/
    );
});

// =====================================
// PRESERVAR DEMAIS MODULOS
// =====================================

test("Politica fiscal nao altera aprovacao de outros modulos", () => {

    const env = environment({

        FISCAL_CERTIFICATE_TEST_ENABLED: "false",

        APPROVAL_DATABASE:
            "pdv_approval_test",

        MONGODB_URI:
            "mongodb://127.0.0.1:27017/pdv_approval_test"
    });

    assert.equal(

        isApprovalEnvironment(

            connection({

                name: "pdv_approval_test"
            }),

            "PDV_TEST_ENABLED",

            env
        ),

        true
    );

    assert.doesNotThrow(

        () => validateStartup(env)
    );
});

// =====================================
// BLOQUEIO DO ACBR
// =====================================

test("ACBr bloqueado antes de iniciar em configuracao fiscal invalida", async () => {

    const previous =
        process.env.APPROVAL_DATABASE;

    try {

        process.env.APPROVAL_DATABASE =
            "unauthorized_database";

        await assert.rejects(

            runAcbrHealthCheck(),

            {

                code:
                    "ACBR_APPROVAL_ENVIRONMENT_REQUIRED"
            }
        );

    } finally {

        if (previous === undefined) {

            delete process.env.APPROVAL_DATABASE;

        } else {

            process.env.APPROVAL_DATABASE =
                previous;
        }
    }
});

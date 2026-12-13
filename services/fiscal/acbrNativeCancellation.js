
"use strict";

const crypto = require("node:crypto");

const {
    isFiscalApprovalConfiguration
} = require("../../config/environment");

const {
    prepareExperimentalCancellation
} = require("./nfceCancellation");

const {
    interpretExperimentalNativeResponse
} = require("./nfceCancellationRecovery");

const NS =
    "http://www.portalfiscal.inf.br/nfe";

function fail(code) {

    throw Object.assign(
        new Error(code),
        { code }
    );
}

function guard() {

    if (!isFiscalApprovalConfiguration()) {

        fail("FISCAL_APPROVAL_ENVIRONMENT_REQUIRED");
    }
}

// =====================================
// CONFERIR AMBIENTE NATIVO
// =====================================

function assertHomologation(acbr) {

    for (const [section, field, expected] of [

        ["NFe", "Ambiente", "1"],

        ["NFe", "ModeloDF", "1"],

        ["NFe", "FormaEmissao", "0"],

        ["DFe", "UF", "RJ"]

    ]) {

        if (

            String(
                acbr.configLerValor(section, field)
            ).trim() !== expected

        ) {

            fail("NFCE_CANCEL_NATIVE_ENVIRONMENT_INVALID");
        }
    }
}

// =====================================
// VALIDAR DIGITO DA CHAVE
// =====================================

function validateAccessKey(key) {

    if (
        typeof key !== "string" ||

        !/^\d{44}$/.test(key)
    ) {

        fail("NFCE_CANCEL_NATIVE_KEY_INVALID");
    }

    let sum = 0;

    let weight = 2;

    for (let i = 42; i >= 0; i--) {

        sum += Number(key[i]) * weight;

        weight = weight === 9

            ? 2

            : weight + 1;
    }

    let digit = 11 - (sum % 11);

    if (digit >= 10) {

        digit = 0;
    }

    if (Number(key[43]) !== digit) {

        fail("NFCE_CANCEL_NATIVE_KEY_INVALID");
    }

    return true;
}

// =====================================
// PREPARAR LOTE DO EVENTO
// =====================================

function buildEventBatch(request, batchId = 1) {

    if (

        !Number.isSafeInteger(batchId) ||

        batchId < 1 ||

        batchId > 2147483647

    ) {

        fail("NFCE_CANCEL_NATIVE_BATCH_INVALID");
    }

    validateAccessKey(request.accessKey);

    // Reutilizar verificacao de integridade
    // do motor de cancelamento.

    interpretExperimentalNativeResponse({

        request,

        responseXml: "",

        experimentalCancellationTest: true
    });

    return (

        '<envEvento xmlns="' + NS + '" versao="1.00">' +

        "<idLote>" + batchId + "</idLote>" +

        request.xml +

        "</envEvento>"
    );
}

// =====================================
// OPERACOES NATIVAS OFFLINE
// =====================================

function createNativeCancellationAdapter(acbr) {

    guard();

    for (const method of [

        "configLerValor",

        "getHandle",

        "LIB_CarregarEventoXML",

        "LIB_LimparListaEventos"

    ]) {

        if (typeof acbr?.[method] !== "function") {

            fail("NFCE_CANCEL_NATIVE_METHOD_UNAVAILABLE");
        }
    }

    function clear() {

        if (

            acbr.LIB_LimparListaEventos(
                acbr.getHandle()
            ) !== 0

        ) {

            fail("NFCE_CANCEL_NATIVE_CLEAR_FAILED");
        }
    }

    function prepareOffline(input) {

        guard();

        assertHomologation(acbr);

        const request =
            prepareExperimentalCancellation(input);

        const batchXml =
            buildEventBatch(request);

        try {

            clear();

            if (

                acbr.LIB_CarregarEventoXML(

                    acbr.getHandle(),

                    batchXml

                ) !== 0

            ) {

                fail("NFCE_CANCEL_NATIVE_LOAD_FAILED");
            }

            assertHomologation(acbr);

            return {

                eventId: request.eventId,

                requestHash: request.requestHash,

                batchHash: crypto

                    .createHash("sha256")

                    .update(batchXml, "utf8")

                    .digest("hex"),

                environment: "homologation",

                simulation: true,

                nativeEventLoaded: true,

                signed: false,

                schemaValidated: false,

                cancelled: false,

                transmitted: false,

                automaticRetry: false,

                emissionEnabled: false
            };

        } finally {

            clear();
        }
    }

    // Nenhuma operacao de envio nativo
    // sera habilitada nesta etapa.

    function send() {

        fail("NFCE_REAL_CANCELLATION_DISABLED");
    }

    return {

        prepareOffline,

        send
    };
}

module.exports = {

    validateAccessKey,

    buildEventBatch,

    createNativeCancellationAdapter
};

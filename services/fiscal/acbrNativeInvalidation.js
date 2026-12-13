
"use strict";

const {

    isFiscalApprovalConfiguration

} = require("../../config/environment");

const {

    prepareExperimentalInvalidation,

    interpretExperimentalInvalidation

} = require("./nfceInvalidation");

function fail(code) {

    throw Object.assign(

        new Error(code),

        { code }
    );
}

function guard() {

    if (!isFiscalApprovalConfiguration()) {

        fail("NFCE_INVALIDATION_ENVIRONMENT_REQUIRED");
    }
}

// =====================================
// PREPARAR PARAMETROS DO ACBR
// =====================================

function prepareNativeInvalidation(input) {

    guard();

    const request =
        prepareExperimentalInvalidation(input);

    return {

        request,

        parameters: {

            cnpj: request.issuerCnpj,

            justification: request.justification,

            year: Number(
                request.gapDate.slice(0, 4)
            ),

            documentModel: 65,

            series: request.series,

            firstNumber: request.firstNumber,

            lastNumber: request.lastNumber
        },

        environment: "homologation",

        simulation: true,

        nativeExecutionEnabled: false,

        signed: false,

        transmitted: false,

        invalidated: false,

        emissionEnabled: false
    };
}

// =====================================
// INTERPRETAR RESPOSTA NATIVA SIMULADA
// =====================================

function interpretNativeInvalidation({

    request,

    response,

    experimentalInvalidationTest = false

}) {

    guard();

    // Validar integridade da solicitacao
    // antes de interpretar qualquer resposta.

    const unknown =
        interpretExperimentalInvalidation({

            request,

            responseXml: "",

            experimentalInvalidationTest
        });

    if (

        typeof response !== "string" ||

        Buffer.byteLength(response, "utf8") > 524288 ||

        !response.trim()

    ) {

        return unknown;
    }

    try {

        const fields = new Map();

        let sections = 0;

        let inside = false;

        for (const line of response.split(/\r?\n/)) {

            const text = line.trim();

            if (!text) continue;

            if (/^\[.*\]$/.test(text)) {

                if (

                    text.toLowerCase() !==
                        "[inutilizacao]" ||

                    sections !== 0

                ) {

                    return unknown;
                }

                sections++;

                inside = true;

                continue;
            }

            if (!inside) {

                return unknown;
            }

            const separator = text.indexOf("=");

            if (separator < 1) {

                return unknown;
            }

            const name = text

                .slice(0, separator)

                .trim()

                .toLowerCase();

            const value = text

                .slice(separator + 1)

                .trim();

            if (fields.has(name)) {

                return unknown;
            }

            fields.set(name, value);
        }

        if (

            sections !== 1 ||

            fields.get("tpamb") !== "2" ||

            fields.get("cuf") !== "33" ||

            !/^\d{3}$/.test(
                fields.get("cstat") || ""
            )

        ) {

            return unknown;
        }

        const xml = fields.get("xml");

        if (!xml) {

            return unknown;
        }

        const result =
            interpretExperimentalInvalidation({

                request,

                responseXml: xml,

                experimentalInvalidationTest: true
            });

        if (

            result.cStat !==
                Number(fields.get("cstat"))

        ) {

            return unknown;
        }

        if (

            fields.has("nprot") &&

            fields.get("nprot") !== result.protocol

        ) {

            return unknown;
        }

        if (

            fields.has("dhrecbto") &&

            result.receivedAt &&

            Date.parse(fields.get("dhrecbto")) !==
                Date.parse(result.receivedAt)

        ) {

            return unknown;
        }

        return {

            ...result,

            nativeResponseInterpreted: true,

            nativeExecutionEnabled: false,

            providerVerified: false,

            transmitted: false,

            invalidated: false,

            emissionEnabled: false
        };

    } catch {

        return unknown;
    }
}

// =====================================
// ADAPTADOR SEM OPERACAO REAL
// =====================================

function createNativeInvalidationAdapter() {

    guard();

    return Object.freeze({

        prepare: prepareNativeInvalidation,

        interpret: interpretNativeInvalidation,

        async send() {

            fail("NFCE_REAL_INVALIDATION_DISABLED");
        }
    });
}

module.exports = {

    prepareNativeInvalidation,

    interpretNativeInvalidation,

    createNativeInvalidationAdapter
};

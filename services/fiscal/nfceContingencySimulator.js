
"use strict";

function fail(code) {

    throw Object.assign(
        new Error(code),
        { code }
    );
}

function createContingencySimulator({

    sendResult = "timeout",

    consultResult = "authorized"

} = {}) {

    if (

        !["timeout", "duplicate"].includes(sendResult) ||

        !["authorized", "not_found", "wrong_digest"]
            .includes(consultResult)

    ) {

        fail("NFCE_CONTINGENCY_SIMULATION_INVALID");
    }

    function validate(expected) {

        if (

            expected?.environment !== "homologation" ||

            !/^\d{44}$/.test(expected.accessKey || "") ||

            expected.accessKey[34] !== "9" ||

            !/^[A-Za-z0-9+/]+={0,2}$/
                .test(expected.digest || "")

        ) {

            fail("NFCE_CONTINGENCY_SIMULATION_INVALID");
        }
    }

    return Object.freeze({

        async send(expected) {

            validate(expected);

            if (sendResult === "timeout") {

                fail("SIMULATED_TIMEOUT");
            }

            return [

                "[Envio]",

                "CStat=204",

                "TpAmb=2",

                "CUF=33",

                "chNFe=" + expected.accessKey

            ].join("\n");
        },

        async consult(expected) {

            validate(expected);

            if (consultResult === "not_found") {

                return [

                    "[Consulta]",

                    "CStat=217",

                    "TpAmb=2",

                    "CUF=33",

                    "chNFe=" + expected.accessKey

                ].join("\n");
            }

            const protocol = "000000000000001";

            const receivedAt =

                new Date().toISOString()
                    .slice(0, 19) + "Z";

            const digest =

                consultResult === "wrong_digest"

                    ? Buffer.alloc(20, 7).toString("base64")

                    : expected.digest;

            const xml = [

                '<protNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">',

                "<infProt>",

                "<tpAmb>2</tpAmb>",

                "<verAplic>ESKIMO-SIMULACAO</verAplic>",

                "<chNFe>" + expected.accessKey + "</chNFe>",

                "<dhRecbto>" + receivedAt + "</dhRecbto>",

                "<nProt>" + protocol + "</nProt>",

                "<digVal>" + digest + "</digVal>",

                "<cStat>100</cStat>",

                "<xMotivo>AUTORIZACAO EXCLUSIVAMENTE SIMULADA</xMotivo>",

                "</infProt>",

                "</protNFe>"

            ].join("");

            return [

                "[Consulta]",

                "CStat=100",

                "TpAmb=2",

                "CUF=33",

                "chNFe=" + expected.accessKey,

                "NProt=" + protocol,

                "XML=" + xml

            ].join("\n");
        }
    });
}

module.exports = {

    createContingencySimulator
};

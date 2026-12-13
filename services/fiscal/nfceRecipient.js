"use strict";

const {
    normalizeCpf,
    isValidCpf
} = require("../../utils/validateCpf");

function fail(code) {

    throw Object.assign(
        new Error(code),
        { code }
    );
}

function normalizeRecipientCpf(value) {

    if (
        value === undefined ||
        value === null ||
        value === ""
    ) {

        return null;
    }

    const cpf = normalizeCpf(value);

    if (!cpf || !isValidCpf(cpf)) {

        fail("NFCE_RECIPIENT_CPF_INVALID");
    }

    return cpf;
}

function insertRecipient(xml, value) {

    const cpf = normalizeRecipientCpf(value);

    if (cpf === null) {

        return xml;
    }

    if (

        typeof xml !== "string" ||

        /<dest(?:\s|>)/.test(xml) ||

        xml.split("</emit>").length !== 2

    ) {

        fail("NFCE_RECIPIENT_XML_INVALID");
    }

    return xml.replace(

        "</emit>",

        "</emit>" +

        "<dest>" +

        "<CPF>" + cpf + "</CPF>" +

        "<indIEDest>9</indIEDest>" +

        "</dest>"
    );
}

module.exports = {

    normalizeRecipientCpf,

    insertRecipient
};

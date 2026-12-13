"use strict";

const { parseXml } =
    require("./nfceTransmissionResponse");

const NS = "http://www.portalfiscal.inf.br/nfe";

function children(node, name) {

    return node.children.filter(item =>

        item.name === name &&
        item.namespace === NS
    );
}

function child(node, name, optional = false) {

    const matches = children(node, name);

    if (optional && matches.length === 0) {

        return null;
    }

    if (matches.length !== 1) {

        throw new Error("NFCE_PAYMENT_XML_INVALID");
    }

    return matches[0];
}

function value(node, name, optional = false) {

    const field = child(node, name, optional);

    if (!field) return "";

    if (field.children.length) {

        throw new Error("NFCE_PAYMENT_XML_INVALID");
    }

    return field.text.trim();
}

function cents(value) {

    if (!/^\d{1,13}\.\d{2}$/.test(value)) {

        throw new Error("NFCE_PAYMENT_AMOUNT_INVALID");
    }

    return BigInt(value.replace(".", ""));
}

function paymentSummary(xml) {

    const root = parseXml(xml);

    if (root.name !== "NFe" || root.namespace !== NS) {

        throw new Error("NFCE_PAYMENT_ROOT_INVALID");
    }

    const info = child(root, "infNFe");

    const recipient = child(info, "dest", true);

    let recipientCpf = null;

    if (recipient) {

        const { isValidCpf } =
            require("../../utils/validateCpf");

        recipientCpf = value(recipient, "CPF");

        if (

            !/^\d{11}$/.test(recipientCpf) ||

            !isValidCpf(recipientCpf) ||

            value(recipient, "indIEDest") !== "9" ||

            children(recipient, "CNPJ").length !== 0 ||

            children(recipient, "idEstrangeiro").length !== 0 ||

            children(recipient, "IE").length !== 0

        ) {

            throw new Error("NFCE_RECIPIENT_XML_INVALID");
        }
    }

    const total = child(child(info, "total"), "ICMSTot");

    const pag = child(info, "pag");

    const details = children(pag, "detPag");

    if (!details.length || details.length > 20) {

        throw new Error("NFCE_PAYMENT_COUNT_INVALID");
    }

    let paid = 0n;
    let cash = 0n;

    const payments = details.map(detail => {

        const type = value(detail, "tPag");

        const amount = cents(value(detail, "vPag"));

        if (
            !["01", "03", "04", "10", "11", "12", "17", "20"].includes(type) ||
            amount <= 0n
        ) {

            throw new Error("NFCE_PAYMENT_TYPE_INVALID");
        }

        paid += amount;

        if (type === "01") cash += amount;

        const card = child(detail, "card", true);

        return {

            type,

            amount: amount.toString(),

            integration: card
                ? value(card, "tpIntegra")
                : "",

            acquirerCnpj: card
                ? value(card, "CNPJ", true)
                : "",

            authorization: card
                ? value(card, "cAut", true)
                : ""
        };
    });

    const change = cents(

        value(pag, "vTroco", true) || "0.00"
    );

    const invoice = cents(value(total, "vNF"));

    if (
        invoice <= 0n ||
        paid - change !== invoice ||
        change > cash
    ) {

        throw new Error("NFCE_PAYMENT_TOTAL_MISMATCH");
    }

    return {

        recipientCpf,

        delivery: deliverySummary(info, total),

        itemCount: children(info, "det").length,

        gross: cents(
            value(total, "vProd")
        ).toString(),

        discount: cents(
            value(total, "vDesc")
        ).toString(),

        surcharge: cents(
            value(total, "vOutro")
        ).toString(),

        invoice: invoice.toString(),

        change: change.toString(),

        payments
    };
}

function deliverySummary(info, total) {

    const ide = child(info, "ide", true);

    if (
        !ide ||
        value(ide, "indPres", true) !== "4"
    ) {
        return null;
    }

    const recipient = child(info, "dest");
    const address = child(recipient, "enderDest");
    const transport = child(info, "transp");
    const carrier = child(transport, "transporta");

    const freight = cents(value(total, "vFrete"));
    const other = cents(value(total, "vOutro"));
    const gross = cents(value(total, "vProd"));
    const discount = cents(value(total, "vDesc"));
    const invoice = cents(value(total, "vNF"));

    const intermediary = value(ide, "indIntermed");
    const freightMode = value(transport, "modFrete");

    if (
        intermediary !== "0" ||
        freightMode !== "0" ||
        gross - discount + freight + other !== invoice
    ) {
        throw new Error("NFCE_DELIVERY_INTEGRITY_INVALID");
    }

    const itemCosts = children(info, "det").map(detail => {

        const product = child(detail, "prod");

        return {
            freight: cents(
                value(product, "vFrete", true) || "0.00"
            ).toString(),

            other: cents(
                value(product, "vOutro", true) || "0.00"
            ).toString()
        };
    });

    const allocatedFreight = itemCosts.reduce(
        (sum, item) => sum + BigInt(item.freight),
        0n
    );

    const allocatedOther = itemCosts.reduce(
        (sum, item) => sum + BigInt(item.other),
        0n
    );

    if (
        allocatedFreight !== freight ||
        allocatedOther !== other
    ) {
        throw new Error("NFCE_DELIVERY_ALLOCATION_MISMATCH");
    }

    return {
        presence: "4",

        intermediary,
        freightMode,

        freight: freight.toString(),
        other: other.toString(),

        recipientName: value(recipient, "xNome"),

        address: {
            street: value(address, "xLgr"),
            number: value(address, "nro"),

            complement:
                value(address, "xCpl", true) || "",

            neighborhood: value(address, "xBairro"),
            cityCode: value(address, "cMun"),
            city: value(address, "xMun"),
            state: value(address, "UF"),
            zipCode: value(address, "CEP"),
            countryCode: value(address, "cPais")
        },

        carrier: {
            cnpj: value(carrier, "CNPJ"),
            name: value(carrier, "xNome")
        },

        itemCosts
    };
}

function paymentsMatch(expectedXml, actualXml) {

    try {

        return JSON.stringify(paymentSummary(expectedXml)) ===

            JSON.stringify(paymentSummary(actualXml));

    } catch {

        return false;
    }
}

module.exports = {

    paymentSummary,

    paymentsMatch
};

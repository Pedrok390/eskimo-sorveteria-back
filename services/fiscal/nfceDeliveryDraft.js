"use strict";

const {
    buildOfflineNfceBasket
} = require("./nfceBasket");

const {
    distribute
} = require("./nfceAdjustments");

const {
    formatMoney
} = require("./nfceDraft");

const {
    normalizeRecipientCpf
} = require("./nfceRecipient");

const {
    isValidCnpj
} = require("../../utils/validateCnpj");

function fail(code) {

    throw Object.assign(
        new Error(code),
        { code }
    );
}

function amount(value) {

    if (
        !Number.isSafeInteger(value) ||
        value < 0 ||
        value > 1000000000
    ) {

        fail("NFCE_DELIVERY_AMOUNT_INVALID");
    }

    return value;
}

function text(value, minimum, maximum) {

    if (typeof value !== "string") {

        fail("NFCE_DELIVERY_TEXT_INVALID");
    }

    const result = value.trim();

    if (
        result.length < minimum ||
        result.length > maximum ||
        /[\u0000-\u001f\u007f\ufffe\uffff]/.test(result)
    ) {

        fail("NFCE_DELIVERY_TEXT_INVALID");
    }

    return result
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
}

function tag(name, value) {

    return "<" + name + ">" +
        value +
        "</" + name + ">";
}

function replaceOnce(xml, pattern, replacement) {

    const matches = [...xml.matchAll(pattern)];

    if (matches.length !== 1) {

        fail("NFCE_DELIVERY_XML_STRUCTURE_INVALID");
    }

    return xml.replace(
        pattern,
        () => replacement
    );
}

// =====================================
// IDENTIFICACAO DO DESTINATARIO
// =====================================

function buildRecipient(delivery) {

    const cpf = normalizeRecipientCpf(
        delivery.recipientCpf
    );

    if (!cpf) {

        fail("NFCE_DELIVERY_RECIPIENT_REQUIRED");
    }

    const address = delivery.address;

    if (!address) {

        fail("NFCE_DELIVERY_ADDRESS_REQUIRED");
    }

    // Primeira implementacao limitada
    // ao municipio do Rio de Janeiro.

    if (
        address.state !== "RJ" ||
        address.cityCode !== "3304557" ||
        address.city !== "Rio de Janeiro" ||
        !/^\d{8}$/.test(address.zipCode || "")
    ) {

        fail("NFCE_DELIVERY_ADDRESS_UNSUPPORTED");
    }

    const addressXml =
        tag("xLgr", text(address.street, 2, 60)) +

        tag("nro", text(address.number, 1, 60)) +

        (
            address.complement

                ? tag(
                    "xCpl",
                    text(address.complement, 1, 60)
                )

                : ""
        ) +

        tag(
            "xBairro",
            text(address.neighborhood, 2, 60)
        ) +

        tag("cMun", address.cityCode) +

        tag("xMun", address.city) +

        tag("UF", address.state) +

        tag("CEP", address.zipCode) +

        tag("cPais", "1058") +

        tag("xPais", "BRASIL");

    return {

        cpf,

        xml:
            "<dest>" +

            tag("CPF", cpf) +

            tag(
                "xNome",
                "NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL"
            ) +

            tag("enderDest", addressXml) +

            tag("indIEDest", "9") +

            "</dest>"
    };
}

// =====================================
// IDENTIFICACAO DO TRANSPORTADOR
// =====================================

function buildTransport(delivery) {

    const carrier = delivery.carrier;

    if (
        !carrier ||
        typeof carrier.cnpj !== "string" ||
        !/^\d{14}$/.test(carrier.cnpj) ||
        !isValidCnpj(carrier.cnpj)
    ) {

        fail("NFCE_DELIVERY_CARRIER_REQUIRED");
    }

    return "<transp>" +

        tag("modFrete", "0") +

        "<transporta>" +

        tag("CNPJ", carrier.cnpj) +

        tag("xNome", text(carrier.name, 2, 60)) +

        "</transporta>" +

        "</transp>";
}

// =====================================
// DISTRIBUIR FRETE E TAXA POR PRODUTO
// =====================================

function allocateDeliveryCosts(
    items,
    deliveryFeeCents,
    serviceFeeCents
) {

    if (
        !Array.isArray(items) ||
        items.length === 0 ||
        items.length > 200
    ) {

        fail("NFCE_DELIVERY_ITEMS_INVALID");
    }

    const weights = items.map(item => {

        if (
            (item.surchargeCents ?? 0) !== 0 ||
            !Number.isSafeInteger(item.quantity) ||
            item.quantity < 1
        ) {

            fail("NFCE_DELIVERY_ITEM_INVALID");
        }

        const gross = amount(
            item.quantity *
            amount(item.unitPriceCents)
        );

        const net = amount(
            gross -
            amount(item.discountCents ?? 0)
        );

        if (net <= 0) {

            fail("NFCE_DELIVERY_ITEM_INVALID");
        }

        return net;
    });

    const freight = distribute(
        deliveryFeeCents,
        weights
    );

    const other = distribute(
        serviceFeeCents,
        weights
    );

    return {

        freight,

        other,

        items: items.map((item, index) => ({

            ...item,

            surchargeCents: amount(
                freight[index] +
                other[index]
            )
        }))
    };
}

// =====================================
// GERAR XML EXPERIMENTAL
// =====================================

function buildOfflineDeliveryDraft(input) {

    if (

        input.environment !== "homologation" ||

        input.offlineTest !== true ||

        input.historicalTaxTest !== true ||

        input.experimentalDeliveryTest !== true

    ) {

        fail("NFCE_DELIVERY_TEST_REQUIRED");
    }

    const delivery = input.delivery;

    if (!delivery) {

        fail("NFCE_DELIVERY_DATA_REQUIRED");
    }

    const recipient = buildRecipient(delivery);

    const transport = buildTransport(delivery);

    const deliveryFeeCents =
        amount(delivery.deliveryFeeCents);

    const serviceFeeCents =
        amount(delivery.serviceFeeCents ?? 0);

    const allocation = allocateDeliveryCosts(

        input.items,

        deliveryFeeCents,

        serviceFeeCents
    );

    // Reaproveitar os calculos experimentais
    // de tributos sobre os valores adicionais.
    //
    // A politica tributaria definitiva do
    // frete e da taxa ainda exige revisao.

    const basket = buildOfflineNfceBasket({

        ...input,

        recipientCpf: recipient.cpf,

        items: allocation.items
    });

    let xml = basket.xml;

    // =====================================
    // IDENTIFICAR VENDA ONLINE PROPRIA
    // =====================================

    xml = replaceOnce(

        xml,

        /<indPres>1<\/indPres>/g,

        "<indPres>4</indPres>"
    );

    if (!xml.includes("<indIntermed>")) {

        xml = replaceOnce(

            xml,

            /<\/indPres>/g,

            "</indPres><indIntermed>0</indIntermed>"
        );

    } else if (

        !xml.includes(
            "<indIntermed>0</indIntermed>"
        )

    ) {

        fail("NFCE_DELIVERY_INTERMEDIARY_INVALID");
    }

    // =====================================
    // DESTINATARIO E TRANSPORTADOR
    // =====================================

    xml = replaceOnce(

        xml,

        /<dest>[\s\S]*?<\/dest>/g,

        recipient.xml
    );

    xml = replaceOnce(

        xml,

        /<transp>\s*<modFrete>9<\/modFrete>\s*<\/transp>/g,

        transport
    );

    // =====================================
    // SEPARAR FRETE DE OUTRAS DESPESAS
    // =====================================

    let productIndex = 0;

    xml = xml.replace(

        /<prod>[\s\S]*?<\/prod>/g,

        productXml => {

            const index = productIndex++;

            if (index >= allocation.items.length) {

                fail("NFCE_DELIVERY_ITEM_COUNT_INVALID");
            }

            const freight = allocation.freight[index];

            const other = allocation.other[index];

            const combined = freight + other;

            if (combined === 0) {

                return productXml;
            }

            const expected =
                tag("vOutro", formatMoney(combined));

            if (
                productXml.split(expected).length !== 2
            ) {

                fail("NFCE_DELIVERY_ALLOCATION_INVALID");
            }

            let result = productXml.replace(

                expected,

                other > 0

                    ? tag("vOutro", formatMoney(other))

                    : ""
            );

            if (result.includes("<vFrete>")) {

                result = replaceOnce(

                    result,

                    /<vFrete>0\.00<\/vFrete>/g,

                    ""
                );
            }

            if (freight > 0) {

                const position = result.search(

                    /<(?:vSeg|vDesc|vOutro|indTot)>/
                );

                if (position < 0) {

                    fail("NFCE_DELIVERY_XML_STRUCTURE_INVALID");
                }

                result =
                    result.slice(0, position) +

                    tag("vFrete", formatMoney(freight)) +

                    result.slice(position);
            }

            return result;
        }
    );

    if (productIndex !== allocation.items.length) {

        fail("NFCE_DELIVERY_ITEM_COUNT_INVALID");
    }

    // =====================================
    // TOTALIZADORES DA NOTA
    // =====================================

    const totals = [

        ...xml.matchAll(
            /<ICMSTot>[\s\S]*?<\/ICMSTot>/g
        )
    ];

    if (totals.length !== 1) {

        fail("NFCE_DELIVERY_TOTAL_INVALID");
    }

    const originalTotal = totals[0][0];

    let adjustedTotal = replaceOnce(

        originalTotal,

        /<vFrete>0\.00<\/vFrete>/g,

        tag(
            "vFrete",
            formatMoney(deliveryFeeCents)
        )
    );

    adjustedTotal = replaceOnce(

        adjustedTotal,

        /<vOutro>\d+\.\d{2}<\/vOutro>/g,

        tag(
            "vOutro",
            formatMoney(serviceFeeCents)
        )
    );

    xml = xml.replace(

        originalTotal,

        () => adjustedTotal
    );

    const expectedTotal = amount(

        basket.grossCents -

        basket.discountCents +

        deliveryFeeCents +

        serviceFeeCents
    );

    if (

        basket.totalCents !== expectedTotal ||

        !adjustedTotal.includes(
            tag("vNF", formatMoney(expectedTotal))
        ) ||

        Buffer.byteLength(xml, "utf8") > 262144

    ) {

        fail("NFCE_DELIVERY_TOTAL_INVALID");
    }

    return {

        ...basket,

        xml,

        fulfillmentMethod: "delivery",

        deliveryFeeCents,

        serviceFeeCents,

        surchargeCents: serviceFeeCents,

        totalCents: expectedTotal,

        experimental: true,

        signed: false,

        schemaValidated: false,

        authorized: false,

        transmitted: false,

        fiscalPreparationReady: false,

        emissionEnabled: false
    };
}

module.exports = {

    allocateDeliveryCosts,

    buildOfflineDeliveryDraft
};

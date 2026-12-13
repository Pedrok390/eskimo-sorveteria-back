"use strict";

const {

    buildOfflineNfceDraft,

    formatMoney

} = require("./nfceDraft");

const {

    buildContribution

} = require("./nfceTaxGroups");

const {

    isValidCnpj

} = require("../../utils/validateCnpj");

// =====================================
// CONFIGURACOES
// =====================================

const MAX_ITEMS = 500;

const MAX_PAYMENTS = 20;

const PAYMENT_TYPES = Object.freeze({

    cash: "01",

    credit: "03",

    debit: "04",

    pix_dynamic: "17",

    pix_static: "20",

    food_voucher: "10",

    meal_voucher: "11",

    gift_voucher: "12"
});

function fail(code) {

    throw Object.assign(
        new Error(code),
        { code }
    );
}

// =====================================
// VALIDACOES MONETARIAS
// =====================================

function money(value, minimum = 0) {

    if (

        !Number.isSafeInteger(value) ||

        value < minimum ||

        value > 9999999999999

    ) {

        fail("NFCE_BASKET_MONEY_INVALID");
    }

    return value;
}

function sum(a, b) {

    return money(a + b);
}

// =====================================
// ESCAPAR TEXTO XML
// =====================================

function xmlText(value, maxLength) {

    if (

        typeof value !== "string" ||

        !value.trim() ||

        value.trim().length > maxLength ||

        /[\u0000-\u001f\u007f]/.test(value)

    ) {

        fail("NFCE_BASKET_TEXT_INVALID");
    }

    return value.trim()

        .replaceAll("&", "&amp;")

        .replaceAll("<", "&lt;")

        .replaceAll(">", "&gt;")

        .replaceAll('"', "&quot;")

        .replaceAll("'", "&apos;");
}

// =====================================
// ALTERAR SOMENTE XML GERADO INTERNAMENTE
// =====================================

function replaceOnce(xml, pattern, replacement) {

    const matches = [...xml.matchAll(pattern)];

    if (matches.length !== 1) {

        fail("NFCE_BASKET_XML_STRUCTURE_INVALID");
    }

    return xml.replace(
        pattern,
        () => replacement
    );
}

function replaceValue(xml, tag, value) {

    const pattern = new RegExp(

        "<" + tag + ">[^<]*</" + tag + ">",

        "g"
    );

    return replaceOnce(

        xml,

        pattern,

        "<" + tag + ">" +

        value +

        "</" + tag + ">"
    );
}

// =====================================
// GERAR ITEM INDIVIDUAL
// =====================================

function buildItem(context, item, index) {

    if (!item || typeof item !== "object") {

        fail("NFCE_BASKET_ITEM_INVALID");
    }

    if (

        !Number.isSafeInteger(item.quantity) ||

        item.quantity < 1 ||

        item.quantity > 100

    ) {

        fail("NFCE_BASKET_QUANTITY_INVALID");
    }

    const unitPriceCents =
        money(item.unitPriceCents, 1);

    const grossCents =
        money(item.quantity * unitPriceCents, 1);

    const discountCents =
        money(item.discountCents ?? 0);

    if (discountCents >= grossCents) {

        fail("NFCE_BASKET_DISCOUNT_INVALID");
    }

    const surchargeCents =
        money(item.surchargeCents ?? 0);

    if (
        surchargeCents > 0 &&
        context.historicalTaxTest !== true
    ) {
        fail("NFCE_BASKET_SURCHARGE_TEST_REQUIRED");
    }

    const netCents = money(
        grossCents - discountCents + surchargeCents,
        1
    );

    const name = xmlText(item.product?.name, 120);

    // Reutilizar todas as validacoes existentes.

    const draft = buildOfflineNfceDraft({

        ...context,

        product: item.product,

        profile: item.profile,

        quantity: item.quantity,

        unitPriceCents
    });

    const fragments = [

        ...draft.xml.matchAll(
            /<det nItem="1">[\s\S]*?<\/det>/g
        )
    ];

    if (fragments.length !== 1) {

        fail("NFCE_BASKET_ITEM_XML_INVALID");
    }

    let xml = fragments[0][0];

    xml = xml.replace(

        '<det nItem="1">',

        '<det nItem="' + index + '">'
    );

    // O primeiro item mantem a descricao
    // obrigatoria do ambiente de homologacao.

    if (index > 1) {

        xml = replaceValue(xml, "xProd", name);
    }

    // Desconto informado individualmente.

    if (discountCents > 0) {

        xml = replaceOnce(

            xml,

            /<indTot>1<\/indTot>/g,

            "<vDesc>" +

            formatMoney(discountCents) +

            "</vDesc><indTot>1</indTot>"
        );
    }

    // Reproduzir a base tributaria historica
    // exclusivamente no ambiente experimental.

    if (surchargeCents > 0) {
        xml = replaceOnce(
            xml,

            /<indTot>1<\/indTot>/g,

            "<vOutro>" +
            formatMoney(surchargeCents) +
            "</vOutro><indTot>1</indTot>"
        );
    }

    const pis = buildContribution(

        "PIS",

        item.profile.pisCst,

        item.profile.pisRate,

        item.profile.pisCst === "01"
            ? netCents
            : 0
    );

    const cofins = buildContribution(

        "COFINS",

        item.profile.cofinsCst,

        item.profile.cofinsRate,

        item.profile.cofinsCst === "01"
            ? netCents
            : 0
    );

    xml = replaceOnce(

        xml,

        /<PIS>[\s\S]*?<\/PIS>/g,

        pis.xml
    );

    xml = replaceOnce(

        xml,

        /<COFINS>[\s\S]*?<\/COFINS>/g,

        cofins.xml
    );

    return {

        draft,

        xml,

        grossCents,

        discountCents,

        surchargeCents,

        netCents,

        pisCents: pis.cents,

        cofinsCents: cofins.cents
    };
}

// =====================================
// GERAR PAGAMENTOS
// =====================================

function buildPayments(payments, totalCents) {

    if (

        !Array.isArray(payments) ||

        payments.length === 0 ||

        payments.length > MAX_PAYMENTS

    ) {

        fail("NFCE_BASKET_PAYMENTS_INVALID");
    }

    let paidCents = 0;

    let cashCents = 0;

    const fragments = [];

    for (const payment of payments) {

        if (

            !payment ||

            !Object.hasOwn(
                PAYMENT_TYPES,
                payment.type
            )

        ) {

            fail("NFCE_BASKET_PAYMENT_TYPE_INVALID");
        }

        const amountCents =
            money(payment.amountCents, 1);

        paidCents = sum(

            paidCents,

            amountCents
        );

        if (payment.type === "cash") {

            cashCents = sum(

                cashCents,

                amountCents
            );
        }

        let xml =

            "<detPag>" +

            "<tPag>" +

            PAYMENT_TYPES[payment.type] +

            "</tPag>" +

            "<vPag>" +

            formatMoney(amountCents) +

            "</vPag>";

        const electronic =

            ["credit", "debit", "pix_dynamic"]
                .includes(payment.type);

        if (electronic) {

            if (

                !["integrated", "non_integrated"]
                    .includes(payment.integration)

            ) {

                fail("NFCE_BASKET_PAYMENT_INTEGRATION_REQUIRED");
            }

            if (payment.integration === "integrated") {

                if (

                    typeof payment.acquirerCnpj !== "string" ||

                    !isValidCnpj(payment.acquirerCnpj)

                ) {

                    fail("NFCE_BASKET_ACQUIRER_INVALID");
                }

                const authorization = xmlText(

                    payment.authorization,

                    128
                );

                xml +=

                    "<card>" +

                    "<tpIntegra>1</tpIntegra>" +

                    "<CNPJ>" +

                    payment.acquirerCnpj +

                    "</CNPJ>" +

                    "<cAut>" +

                    authorization +

                    "</cAut>" +

                    "</card>";

            } else {

                xml +=

                    "<card>" +

                    "<tpIntegra>2</tpIntegra>" +

                    "</card>";
            }
        }

        fragments.push(

            xml + "</detPag>"
        );
    }

    if (paidCents < totalCents) {

        fail("NFCE_BASKET_PAYMENT_INSUFFICIENT");
    }

    const changeCents =
        paidCents - totalCents;

    if (changeCents > cashCents) {

        fail("NFCE_BASKET_CHANGE_INVALID");
    }

    const xml =

        "<pag>" +

        fragments.join("") +

        (

            changeCents > 0

                ? "<vTroco>" +
                    formatMoney(changeCents) +
                    "</vTroco>"

                : ""
        ) +

        "</pag>";

    return {

        xml,

        paidCents,

        changeCents
    };
}

// =====================================
// GERAR NFC-E COMPLETA
// =====================================

function buildOfflineNfceBasket(input) {

    if (

        input?.environment !== "homologation" ||

        input.offlineTest !== true

    ) {

        fail("NFCE_OFFLINE_TEST_REQUIRED");
    }

    if (

        !Array.isArray(input.items) ||

        input.items.length === 0 ||

        input.items.length > MAX_ITEMS

    ) {

        fail("NFCE_BASKET_ITEMS_INVALID");
    }

    const context = {

        environment: input.environment,

        offlineTest: true,

        historicalTaxTest:
            input.historicalTaxTest === true,

        issuer: input.issuer,

        issuedAt: input.issuedAt,

        series: input.series,

        number: input.number,

        numericCode: input.numericCode
    };

    const items = input.items.map(

        (item, index) => buildItem(

            context,

            item,

            index + 1
        )
    );

    const base = items[0].draft;

    const totals = {

        grossCents: 0,

        discountCents: 0,

        surchargeCents: 0,

        netCents: 0,

        pisCents: 0,

        cofinsCents: 0
    };

    for (const item of items) {

        if (

            item.draft.accessKey !==
                base.accessKey

        ) {

            fail("NFCE_BASKET_KEY_MISMATCH");
        }

        for (const field of Object.keys(totals)) {

            totals[field] = sum(

                totals[field],

                item[field]
            );
        }
    }

    const payments = buildPayments(

        input.payments,

        totals.netCents
    );

    let xml = replaceOnce(

        base.xml,

        /<det nItem="1">[\s\S]*?<\/det>/g,

        items.map(item => item.xml).join("")
    );

    const totalGroups = [

        ...xml.matchAll(
            /<ICMSTot>[\s\S]*?<\/ICMSTot>/g
        )
    ];

    if (totalGroups.length !== 1) {

        fail("NFCE_BASKET_TOTAL_XML_INVALID");
    }

    let totalXml = totalGroups[0][0];

    for (const [tag, amount] of [

        ["vProd", totals.grossCents],

        ["vDesc", totals.discountCents],

        ["vOutro", totals.surchargeCents],

        ["vPIS", totals.pisCents],

        ["vCOFINS", totals.cofinsCents],

        ["vNF", totals.netCents]

    ]) {

        totalXml = replaceValue(

            totalXml,

            tag,

            formatMoney(amount)
        );
    }

    xml = replaceOnce(

        xml,

        /<ICMSTot>[\s\S]*?<\/ICMSTot>/g,

        totalXml
    );

    xml = replaceOnce(

        xml,

        /<pag>[\s\S]*?<\/pag>/g,

        payments.xml
    );

    xml = require("./nfceRecipient")
        .insertRecipient(xml, input.recipientCpf);

    if (Buffer.byteLength(xml, "utf8") > 262144) {

        fail("NFCE_BASKET_XML_LIMIT");
    }

    return {

        ...base,

        xml,

        itemCount: items.length,

        grossCents: totals.grossCents,

        discountCents: totals.discountCents,

        surchargeCents: totals.surchargeCents,

        totalCents: totals.netCents,

        pisCents: totals.pisCents,

        cofinsCents: totals.cofinsCents,

        paidCents: payments.paidCents,

        changeCents: payments.changeCents,

        authorized: false,

        transmitted: false,

        emissionEnabled: false
    };
}

module.exports = {

    buildOfflineNfceBasket
};

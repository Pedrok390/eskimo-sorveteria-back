
"use strict";

const crypto = require("node:crypto");

const {
    isValidCnpj
} = require("../../utils/validateCnpj");

function fail(code) {

    throw Object.assign(
        new Error(code),
        { code }
    );
}

// =====================================
// VALIDAR SNAPSHOT FISCAL
// =====================================

function validateSnapshot(sale) {

    if (
        !sale ||

        sale.environment !== "homologation" ||

        sale.financialValidated !== true ||

        sale.fiscalPreparationReady !== false ||

        sale.simulatedPayment !== true ||

        sale.authorized !== false ||

        sale.transmitted !== false ||

        sale.emissionEnabled !== false
    ) {

        fail("NFCE_ONLINE_EXPERIMENTAL_SALE_REQUIRED");
    }

    const {
        snapshotHash,
        environment,
        financialValidated,
        fiscalPreparationReady,
        authorized,
        transmitted,
        emissionEnabled,
        ...snapshot
    } = sale;

    const calculated = crypto

        .createHash("sha256")

        .update(JSON.stringify(snapshot))

        .digest("hex");

    if (calculated !== snapshotHash) {

        fail("NFCE_ONLINE_SNAPSHOT_MISMATCH");
    }

    if (
        sale.fulfillmentMethod !== "delivery" ||

        !sale.deliveryRecipient ||

        !sale.deliveryRecipient.recipientCpf ||

        !sale.deliveryRecipient.address
    ) {

        fail("NFCE_ONLINE_RECIPIENT_REQUIRED");
    }

    if (
        sale.deliveryRecipient.deliveryFeeCents !==
            sale.deliveryFeeCents ||

        sale.deliveryRecipient.serviceFeeCents !==
            sale.serviceFeeCents
    ) {

        fail("NFCE_ONLINE_DELIVERY_TOTAL_MISMATCH");
    }
}

// =====================================
// DADOS EXPERIMENTAIS DO PAGAMENTO
// =====================================

function buildPayments(sale, evidence) {

    if (
        !Array.isArray(evidence) ||

        !Array.isArray(sale.payments) ||

        sale.payments.length === 0 ||

        evidence.length !== sale.payments.length
    ) {

        fail("NFCE_ONLINE_PAYMENT_EVIDENCE_REQUIRED");
    }

    const used = new Set();

    let total = 0;

    const payments = sale.payments.map(payment => {

        const matches = evidence.filter(item =>

            item.paymentId === payment.paymentId

        );

        if (matches.length !== 1) {

            fail("NFCE_ONLINE_PAYMENT_EVIDENCE_MISMATCH");
        }

        const item = matches[0];

        if (
            used.has(payment.paymentId) ||

            item.source !== "test_fixture" ||

            item.storeId !== sale.storeId ||

            item.orderId !== sale.orderId ||

            item.attemptId !== payment.attemptId ||

            item.provider !== "mercado_pago" ||

            item.providerPaymentId !==
                payment.providerPaymentId ||

            item.amountCents !==
                payment.amountCents ||

            payment.provider !== "mercado_pago" ||

            payment.type !== "pix_dynamic" ||

            payment.integration !== "integrated" ||

            typeof payment.providerPaymentId !== "string" ||

            !payment.providerPaymentId.startsWith(
                "LOCAL-SIMULATION-"
            )
        ) {

            fail("NFCE_ONLINE_PAYMENT_EVIDENCE_MISMATCH");
        }

        used.add(payment.paymentId);

        if (
            typeof item.acquirerCnpj !== "string" ||

            !/^\d{14}$/.test(item.acquirerCnpj) ||

            !isValidCnpj(item.acquirerCnpj)
        ) {

            fail("NFCE_ONLINE_ACQUIRER_INVALID");
        }

        if (
            typeof item.authorization !== "string" ||

            !/^TESTE-[A-Z0-9-]{1,100}$/.test(
                item.authorization
            )
        ) {

            fail("NFCE_ONLINE_AUTHORIZATION_REQUIRED");
        }

        if (
            !Number.isSafeInteger(payment.amountCents) ||

            payment.amountCents <= 0
        ) {

            fail("NFCE_ONLINE_PAYMENT_AMOUNT_INVALID");
        }

        total += payment.amountCents;

        return {

            type: "pix_dynamic",

            integration: "integrated",

            amountCents: payment.amountCents,

            acquirerCnpj: item.acquirerCnpj,

            authorization: item.authorization

        };
    });

    if (
        total !== sale.totalCents ||

        total !== sale.paidCents
    ) {

        fail("NFCE_ONLINE_PAYMENT_TOTAL_MISMATCH");
    }

    return payments;
}

// =====================================
// TRANSPORTADOR EXPERIMENTAL
// =====================================

function buildCarrier(sale, evidence) {

    if (
        !evidence ||

        evidence.source !== "test_fixture" ||

        evidence.storeId !== sale.storeId ||

        evidence.orderId !== sale.orderId ||

        evidence.provider !== "uber_direct"
    ) {

        fail("NFCE_ONLINE_CARRIER_EVIDENCE_MISMATCH");
    }

    if (
        typeof evidence.cnpj !== "string" ||

        !/^\d{14}$/.test(evidence.cnpj) ||

        !isValidCnpj(evidence.cnpj)
    ) {

        fail("NFCE_ONLINE_CARRIER_CNPJ_INVALID");
    }

    if (
        typeof evidence.name !== "string" ||

        !evidence.name.startsWith(
            "TRANSPORTADOR FICTICIO"
        ) ||

        evidence.name.length > 60
    ) {

        fail("NFCE_ONLINE_CARRIER_NAME_INVALID");
    }

    return {

        cnpj: evidence.cnpj,

        name: evidence.name

    };
}

// =====================================
// MONTAR ENTRADA FISCAL EXPERIMENTAL
// =====================================

function buildExperimentalOnlineDeliveryInput({

    sale,

    paymentEvidence,

    carrierEvidence,

    document,

    experimentalProviderTest = false

}) {

    if (
        experimentalProviderTest !== true ||

        document?.environment !== "homologation" ||

        document?.offlineTest !== true
    ) {

        fail("NFCE_ONLINE_PROVIDER_TEST_REQUIRED");
    }

    validateSnapshot(sale);

    const payments =
        buildPayments(sale, paymentEvidence);

    const carrier =
        buildCarrier(sale, carrierEvidence);

    return {

        storeId: sale.storeId,

        environment: "homologation",

        offlineTest: true,

        historicalTaxTest: true,

        experimentalDeliveryTest: true,

        issuedAt: document.issuedAt,

        series: document.series,

        number: document.number,

        numericCode: document.numericCode,

        items: structuredClone(sale.items),

        payments,

        delivery: {

            ...structuredClone(
                sale.deliveryRecipient
            ),

            carrier

        }
    };
}

module.exports = {

    buildExperimentalOnlineDeliveryInput

};

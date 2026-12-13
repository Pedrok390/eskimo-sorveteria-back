"use strict";

const path = require("node:path");

const crypto = require("node:crypto");

const mongoose = require("mongoose");

const {
    isApprovalEnvironment
} = require("../../config/environment");

const {
    withFiscalCertificate
} = require("./certificateAccess");

const {
    createChainProtectedAccess
} = require("./certificateChainGate");

const {
    runIsolatedWorker
} = require("./acbrProcess");

const {
    createVerificationSnapshot
} = require("./verificationSnapshot");

const {
    prepareOfflineNfceDraft,
    prepareOfflineNfceBasket
} = require("./nfcePreparation");

const {
    verificationRead
} = require("./verificationRead");

const FiscalSettings = require(
    "../../models/fiscalSettings"
);

const FiscalCertificate = require(
    "../../models/fiscalCertificates"
);

const FiscalProductSettings = require(
    "../../models/fiscalProductSettings"
);

const StoreProduct = require(
    "../../models/storeProducts"
);

require("../../models/products");

const {

    validateEligibility,

    convertExperimentalContingencyDraft,

    assertContingencyXml

} = require("./nfceContingency");

const WORKER_PATH = path.join(

    __dirname,

    "nfceSigningWorker.js"
);

// =====================================
// ERROS CONTROLADOS
// =====================================

function fail(code) {

    throw Object.assign(

        new Error(code),

        { code }
    );
}

function guard() {

    if (

        !isApprovalEnvironment(

            mongoose.connection,

            "FISCAL_CERTIFICATE_TEST_ENABLED"
        )

    ) {

        fail("FISCAL_APPROVAL_ENVIRONMENT_REQUIRED");
    }
}

function identifier(value) {

    if (

        typeof value !== "string" ||

        !/^[a-f0-9]{24}$/i.test(value)

    ) {

        fail("NFCE_SIGNING_ID_INVALID");
    }

    return value.toLowerCase();
}

// =====================================
// CONFERIR VERIFICACOES FISCAIS
// =====================================

function validateReadiness(status, snapshot) {

    if (

        !status ||

        status.environment !== "homologation" ||

        status.documentModel !== 65 ||

        status.emissionEnabled !== false ||

        status.issuerRevision !==
            snapshot.issuerRevision ||

        status.certificateRevision !==
            snapshot.certificateRevision

    ) {

        fail("NFCE_SIGNING_SNAPSHOT_INVALID");
    }

    const automatic =
        status.checks?.automatic;

    const registration =
        status.checks?.registration_cisc;

    if (

        automatic?.status !== "passed" ||

        automatic.matchesCurrentSnapshot !== true ||

        automatic.validity?.current !== true

    ) {

        fail("NFCE_SIGNING_VERIFICATION_REQUIRED");
    }

    if (

        registration?.status !== "confirmed" ||

        registration.matchesCurrentSnapshot !== true ||

        registration.validity?.current !== true

    ) {

        fail("NFCE_SIGNING_REGISTRATION_REQUIRED");
    }

    return true;
}

// =====================================
// RECUPERAR CADASTROS REAIS
// =====================================

async function readContext(storeId, storeProductId) {

    guard();

    const [

        issuer,

        certificate,

        configuration,

        storeProduct

    ] = await Promise.all([

        FiscalSettings.findOne({

            store: storeId

        }).lean(),

        FiscalCertificate.findOne({

            store: storeId,

            environment: "homologation",

            certificateType: "A1"

        }).select(

            "store environment certificateType " +
            "metadata status updatedAt __v"

        ).lean(),

        FiscalProductSettings.findOne({

            store: storeId

        }).lean(),

        (
            Array.isArray(storeProductId)

                ? StoreProduct.find({

                    _id: { $in: storeProductId },

                    store: storeId
                })

                : StoreProduct.findOne({

                    _id: storeProductId,

                    store: storeId
                })

        ).populate(

            "product",

            "name category"

        ).lean()
    ]);

    guard();

    if (!issuer || !certificate || !configuration || !storeProduct) {

        fail("NFCE_SIGNING_DATA_MISSING");
    }

    const snapshot = createVerificationSnapshot({

        issuer,

        certificate
    });

    const status =
        await verificationRead.getStatus(storeId);

    validateReadiness(status, snapshot);

    return {

        issuer,

        configuration,

        storeProduct,

        snapshot,

        fingerprint256:
            certificate.metadata.fingerprint256
    };
}

// =====================================
// VALIDAR RESPOSTA DO WORKER
// =====================================

function validateSigningResponse(
    response,
    draft,
    fingerprint256
) {

    const data = response?.data;

    if (

        response?.ok !== true ||

        !data ||

        data.environment !== "homologation" ||

        data.documentModel !== 65 ||

        data.ownershipVerified !== true ||

        data.certificateMatched !== true ||

        data.signed !== true ||

        data.schemaValidated !== true ||

        data.authorized !== false ||

        data.transmitted !== false ||

        data.emissionEnabled !== false ||

        data.accessKey !== draft.accessKey ||

        data.totalCents !== draft.totalCents ||

        data.fingerprint256 !== fingerprint256 ||

        !/^[a-f0-9]{64}$/.test(data.xmlHash || "") ||

        !Number.isSafeInteger(data.xmlBytes) ||

        data.xmlBytes <= 0 ||

        data.xmlBytes > 262144

    ) {

        fail("NFCE_SIGNING_RESPONSE_INVALID");
    }

    return {

        accessKey: data.accessKey,

        totalCents: data.totalCents,

        xmlHash: data.xmlHash,

        xmlBytes: data.xmlBytes,

        environment: "homologation",

        documentModel: 65,

        signed: true,

        schemaValidated: true,

        authorized: false,

        transmitted: false,

        persisted: false,

        numberReserved: false,

        emissionEnabled: false
    };
}

// =====================================
// SERVICO INTERNO DE ASSINATURA
// =====================================

function createOfflineSigning({

    environmentGuard,

    contextReader,

    protectedCertificateAccess,

    workerRunner

}) {

    let busy = false;

    return async function sign(input) {

        environmentGuard();

        if (

            input?.environment !== "homologation" ||

            input.offlineTest !== true

        ) {

            fail("NFCE_SIGNING_OFFLINE_REQUIRED");
        }

        if (busy) {

            fail("NFCE_SIGNING_BUSY");
        }

        const storeId =
            identifier(input.storeId);

        const basket = input.items !== undefined;

        const deliveryRequested =
            input.delivery !== undefined ||
            input.experimentalDeliveryTest !== undefined;

        const contingencyRequested =
            input.contingencyContext !== undefined;

        if (contingencyRequested) {

            if (!basket || deliveryRequested) {

                fail("NFCE_CONTINGENCY_BASKET_INVALID");
            }

            validateEligibility(
                input.contingencyContext
            );
        }

        if (

            deliveryRequested &&
            (
                !basket ||
                input.experimentalDeliveryTest !== true ||
                !input.delivery ||
                input.historicalTaxTest !== true
            )
        ) {
            fail("NFCE_DELIVERY_TEST_REQUIRED");
        }

        if (
            !basket &&
            input.recipientCpf !== undefined &&
            input.recipientCpf !== null &&
            input.recipientCpf !== ""
        ) {

            fail("NFCE_RECIPIENT_BASKET_REQUIRED");
        }

        if (basket) {

            if (
                !Array.isArray(input.items) ||
                input.items.length === 0 ||
                input.items.length > 500 ||
                input.storeProductId !== undefined
            ) {

                fail("NFCE_SIGNING_ITEMS_INVALID");
            }

            input = structuredClone(input);
        }

        const storeProductId = basket

            ? [...new Set(
                input.items.map(item =>
                    identifier(item?.storeProductId)
                )
            )]

            : identifier(input.storeProductId);

        busy = true;

        try {

            const before = await contextReader(

                storeId,

                storeProductId
            );

            function prepare(context) {

                if (basket) {

                    const prepared =
                        prepareOfflineNfceBasket({

                        storeId,

                        environment: "homologation",

                        offlineTest: true,

                        historicalTaxTest:
                            input.historicalTaxTest === true,

                        issuer: context.issuer,

                        configuration: context.configuration,

                        storeProducts: context.storeProduct,

                        issuedAt: input.issuedAt,

                        series: input.series,

                        number: input.number,

                        numericCode: input.numericCode,

                        items: input.items,

                        recipientCpf: input.recipientCpf,

                        delivery: input.delivery,

                        experimentalDeliveryTest:
                            input.experimentalDeliveryTest,

                        payments: input.payments
                    });

                    if (contingencyRequested) {

                        return convertExperimentalContingencyDraft({

                            original: prepared,

                            context:
                                input.contingencyContext,

                            issuedAt: input.issuedAt
                        });
                    }

                    return prepared;
                }

                return prepareOfflineNfceDraft({

                    storeId,

                    environment: "homologation",

                    offlineTest: true,

                    issuer: context.issuer,

                    historicalTaxTest:
                        input.historicalTaxTest === true,

                    configuration:
                        context.configuration,

                    storeProduct:
                        context.storeProduct,

                    issuedAt: input.issuedAt,

                    series: input.series,

                    number: input.number,

                    numericCode: input.numericCode,

                    quantity: input.quantity,

                    unitPriceCents:
                        input.unitPriceCents
                });
            }

            const draft = prepare(before);

            const response =
                await protectedCertificateAccess(

                    storeId,

                    async material => {

                        environmentGuard();

                        const payload = {

                            pfx:
                                material.pfx.toString("base64"),

                            password:
                                material.password,

                            serialNumber:
                                material.serialNumber,

                            issuerCnpj:
                                material.issuerCnpj,

                            fingerprint256:
                                before.fingerprint256,

                            draft
                        };

                        try {

                            return await workerRunner({

                                workerPath: WORKER_PATH,

                                input: payload,

                                timeoutMs: 45000
                            });

                        } finally {

                            payload.pfx = null;

                            payload.password = null;
                        }
                    },

                    before.snapshot
                );

            const result = validateSigningResponse(

                response,

                draft,

                before.fingerprint256
            );

            // Conferir integridade do XML recebido.
            // O XML permanece restrito ao fluxo interno.

            const signedXml = response.data.signedXml;

            if (

                typeof signedXml !== "string" ||

                Buffer.byteLength(signedXml, "utf8") !==
                    result.xmlBytes ||

                crypto.createHash("sha256")
                    .update(signedXml, "utf8")
                    .digest("hex") !== result.xmlHash

            ) {

                fail("NFCE_SIGNED_XML_INTEGRITY_FAILED");
            }

            if (

                basket &&

                !require("./nfceBasketIntegrity")
                    .paymentsMatch(draft.xml, signedXml)

            ) {

                fail("NFCE_SIGNING_PAYMENTS_MISMATCH");
            }

            if (contingencyRequested) {

                assertContingencyXml(

                    draft,

                    signedXml
                );
            }

            const after = await contextReader(

                storeId,

                storeProductId
            );

            environmentGuard();

            if (

                before.snapshot.issuerRevision !==
                    after.snapshot.issuerRevision ||

                before.snapshot.certificateRevision !==
                    after.snapshot.certificateRevision ||

                before.fingerprint256 !==
                    after.fingerprint256 ||

                before.configuration.revision !==
                    after.configuration.revision ||

                prepare(after).xml !== draft.xml

            ) {

                fail("NFCE_SIGNING_CONTEXT_CHANGED");
            }

            return {

                ...result,

                storeId,

                ...(basket

                    ? {

                        fiscalProfiles: draft.fiscalProfiles,

                        itemCount: draft.itemCount,

                        grossCents: draft.grossCents,

                        discountCents: draft.discountCents,

                        surchargeCents: draft.surchargeCents,

                        paidCents: draft.paidCents,

                        changeCents: draft.changeCents,

                        pisCents: draft.pisCents,

                        cofinsCents: draft.cofinsCents
                    }

                    : {

                        fiscalProfile: draft.fiscalProfile
                    }),

                ...(contingencyRequested

                    ? {

                        contingency: true,

                        emissionType: 9,

                        simulation: true,

                        contingencyIssuedAt:
                            draft.contingencyIssuedAt,

                        contingencyStartedAt:
                            draft.contingencyStartedAt,

                        contingencyReason:
                            draft.contingencyReason,

                        contingencyJustification:
                            draft.contingencyJustification,

                        operationalAlertAt:
                            draft.operationalAlertAt,

                        legalDeadlineVerified: false,

                        queued: false,

                        automaticRetry: false
                    }

                    : {}),

                ...(input.returnArtifact === true

                    ? {

                        signedXml,

                        fingerprint256:
                            before.fingerprint256
                    }

                    : {})
            };

        } finally {

            busy = false;
        }
    };
}

// =====================================
// DEPENDENCIAS REAIS
// =====================================

const signOfflineNfce = createOfflineSigning({

    environmentGuard: guard,

    contextReader: readContext,

    protectedCertificateAccess:

        createChainProtectedAccess({

            certificateAccess:
                withFiscalCertificate
        }),

    workerRunner:
        runIsolatedWorker
});

module.exports = {

    validateReadiness,

    validateSigningResponse,

    createOfflineSigning,

    signOfflineNfce
};

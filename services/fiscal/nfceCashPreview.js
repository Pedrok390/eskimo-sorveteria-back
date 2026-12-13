"use strict";

// Colecoes persistentes EXCLUSIVAMENTE experimentais.
// Nunca utilizar como numeracao fiscal oficial.

const SUFFIX = "000000000000000000000001";

let dependencies = null;
let preparation = null;

const inFlight = new Map();

// =====================================
// VALIDAR AMBIENTE
// =====================================

function guard() {

    const mongoose = require("mongoose");

    const { isApprovalEnvironment } =
        require("../../config/environment");

    if (

        process.env.PDV_FISCAL_OFFLINE_PREVIEW_ENABLED !== "true" ||

        !isApprovalEnvironment(
            mongoose.connection,
            "PDV_TEST_ENABLED"
        ) ||

        !isApprovalEnvironment(
            mongoose.connection,
            "FISCAL_CERTIFICATE_TEST_ENABLED"
        )

    ) {

        throw Object.assign(
            new Error("Ambiente fiscal experimental indisponivel"),
            { code: "NFCE_CASH_PREVIEW_DISABLED" }
        );
    }
}

// =====================================
// CARREGAR MODELOS EXPERIMENTAIS
// =====================================

function getDependencies() {

    guard();

    if (dependencies) return dependencies;

    const mongoose = require("mongoose");

    const BindingBase =
        require("../../models/fiscalPdvBindings");

    const ReservationBase =
        require("../../models/fiscalDocumentReservations");

    const DocumentBase =
        require("../../models/fiscalSignedDocuments");

    function model(base, name, prefix) {

        const schema = base.schema.clone();

        schema.set("autoCreate", false);
        schema.set("autoIndex", false);

        return mongoose.models[name] ||

            mongoose.model(
                name,
                schema,
                prefix + SUFFIX
            );
    }

    dependencies = {

        bindingModel: model(
            BindingBase,
            "CashPreviewBinding",
            "nfce_pdv_binding_test_"
        ),

        reservationModel: model(
            ReservationBase,
            "CashPreviewReservation",
            "nfce_pdv_reservation_test_"
        ),

        documentModel: model(
            DocumentBase,
            "CashPreviewDocument",
            "nfce_pdv_document_test_"
        )
    };

    return dependencies;
}

// =====================================
// RESPOSTA PUBLICA RESTRITA
// =====================================

function statusResult(status, reason = "") {

    return {

        status,

        reason,

        experimental: true,

        environment: "homologation",

        authorized: false,

        transmitted: false,

        emissionEnabled: false
    };
}

// =====================================
// PREPARAR DOCUMENTO APOS VENDA
// =====================================

async function prepareCashPreview(sale) {

    guard();

    const deps = getDependencies();

    if (!preparation) {

        const { createPdvFiscalPreparation } =
            require("./nfcePdvPreparation");

        preparation =
            createPdvFiscalPreparation(deps);
    }

    const key = sale.storeId + ":" + sale._id;

    // Impedir duas assinaturas simultaneas
    // da mesma venda neste processo.

    if (inFlight.has(key)) {

        return inFlight.get(key);
    }

    const operation = (async () => {

        const result = await preparation.prepare({

            storeId: sale.storeId,

            saleId: sale._id
        });

        if (

            result.totalCents !== sale.totalInCents ||

            result.signatureVerified !== true ||

            result.persisted !== true ||

            result.authorized !== false ||

            result.transmitted !== false

        ) {

            throw Object.assign(
                new Error("Resultado fiscal incompatível"),
                { code: "NFCE_CASH_PREVIEW_INVALID" }
            );
        }

        return {

            ...statusResult("signed_offline"),

            documentId: result.documentId,

            signatureVerified: true,

            persisted: true,

            replayed: result.replayed
        };

    })();

    inFlight.set(key, operation);

    try {

        return await operation;

    } finally {

        inFlight.delete(key);
    }
}

// =====================================
// CONSULTAR DOCUMENTO EXISTENTE
// =====================================

async function readCashPreview(sale) {

    guard();

    const {

        bindingModel,

        reservationModel,

        documentModel

    } = getDependencies();

    const binding = await bindingModel.findOne({

        store: sale.storeId,

        saleId: sale._id

    }).lean();

    if (!binding) {

        return statusResult("pending");
    }

    const reservation =
        await reservationModel.findOne({

            store: sale.storeId,

            operationId: binding.operationId,

            environment: "homologation",

            documentModel: 65

        }).lean();

    if (!reservation) {

        return statusResult("pending");
    }

    const document = await documentModel.findOne({

        store: sale.storeId,

        reservationId: reservation._id

    }).lean();

    if (!document) {

        return statusResult("pending");
    }

    const { readPdvFiscalInput } =
        require("./nfcePdvSale");

    const current = await readPdvFiscalInput({

        storeId: sale.storeId,

        saleId: sale._id
    });

    if (

        current.saleSnapshotHash !==
            binding.saleSnapshotHash ||

        binding.experimental !== true ||

        binding.emissionEnabled !== false ||

        document.operationId !==
            binding.operationId ||

        document.operationHash !==
            reservation.operationHash ||

        document.totalCents !==
            sale.totalInCents ||

        document.status !== "signed_offline" ||

        document.signatureVerified !== true ||

        document.schemaValidated !== true ||

        document.authorized !== false ||

        document.transmitted !== false ||

        document.emissionEnabled !== false

    ) {

        return statusResult(
            "pending",
            "NFCE_CASH_PREVIEW_CONFLICT"
        );
    }

    return {

        ...statusResult("signed_offline"),

        documentId: String(document._id),

        signatureVerified: true,

        persisted: true,

        replayed: true
    };
}

// =====================================
// PRESERVAR RESULTADO FINANCEIRO
// =====================================

function createCashPreviewAttachment({

    enabled,

    prepare,

    read

}) {

    return async function attach(sale, action) {

        // Pedidos sem nota permanecem inalterados.

        if (

            !sale ||

            sale.saleType !== "fiscal" ||

            sale.fiscalRequested !== true ||

            sale.environment !== "test" ||

            !enabled()

        ) {

            return sale;
        }

        try {

            const operation =
                action === "read" ? read : prepare;

            const preview =
                await operation(sale);

            return {

                ...sale,

                fiscalPreview: preview
            };

        } catch (error) {

            // A venda financeira ja foi confirmada.
            // Uma falha fiscal nunca deve provocar
            // novo pagamento ou nova baixa de estoque.

            const reason =

                /^(NFCE|FISCAL)_[A-Z0-9_]{1,100}$/
                    .test(error.code || "")

                    ? error.code

                    : "NFCE_CASH_PREVIEW_FAILED";

            return {

                ...sale,

                fiscalPreview: statusResult(
                    "pending",
                    reason
                )
            };
        }
    };
}

const attachCashPreview =
    createCashPreviewAttachment({

        enabled: () =>
            process.env.PDV_FISCAL_OFFLINE_PREVIEW_ENABLED
                === "true",

        prepare: prepareCashPreview,

        read: readCashPreview
    });

module.exports = {

    createCashPreviewAttachment,

    attachCashPreview
};

"use strict";

const crypto = require("node:crypto");

const FiscalSettings =
    require("../../models/fiscalSettings");

const {
    isApprovalEnvironment
} = require("../../config/environment");

const {
    isValidCnpj
} = require("../../utils/validateCnpj");

const {
    readPdvFiscalInput
} = require("./nfcePdvSale");

const {
    createMongoNumberingService
} = require("./nfceNumberingRepository");

const {
    signOfflineNfce
} = require("./nfceSigning");

const {
    createNfceArchive
} = require("./nfceArchive");

const {
    verifySignedXml
} = require("./nfceXmlIntegrity");

const {
    paymentSummary
} = require("./nfceBasketIntegrity");

const {

    normalizeContingencyRequest,

    assertBindingMode,

    bindingOperationHash,

    buildQueueSummary,

    verifyArchivedContingency

} = require("./nfceContingencyQueue");

function fail(code) {

    throw Object.assign(
        new Error(code),
        { code }
    );
}

function identifier(value) {

    if (
        typeof value !== "string" ||
        !/^[a-f0-9]{24}$/.test(value)
    ) {

        fail("NFCE_PDV_PREPARATION_ID_INVALID");
    }

    return value;
}

function createPdvFiscalPreparation({

    bindingModel,
    reservationModel,
    documentModel

}) {

    function guard() {

        const db = bindingModel.db;

        if (

            reservationModel.db !== db ||

            documentModel.db !== db ||

            !isApprovalEnvironment(
                db,
                "FISCAL_CERTIFICATE_TEST_ENABLED"
            ) ||

            !isApprovalEnvironment(
                db,
                "PDV_TEST_ENABLED"
            )

        ) {

            fail("FISCAL_APPROVAL_ENVIRONMENT_REQUIRED");
        }

        // Nesta etapa, utilizar somente
        // colecoes experimentais isoladas.

        const match = bindingModel.collection.name.match(
            /^nfce_pdv_binding_test_([a-f0-9]{24})$/
        );

        if (

            !match ||

            reservationModel.collection.name !==
                "nfce_pdv_reservation_test_" + match[1] ||

            documentModel.collection.name !==
                "nfce_pdv_document_test_" + match[1]

        ) {

            fail("NFCE_PDV_EXPERIMENTAL_COLLECTION_REQUIRED");
        }
    }

    async function ensureIndexes() {

        guard();

        await bindingModel.createIndexes();

        const indexes =
            await bindingModel.collection.indexes();

        for (const [name, key] of [

            ["fiscal_pdv_sale_unique", { store: 1, saleId: 1 }],

            ["fiscal_pdv_order_unique", { orderId: 1 }],

            ["fiscal_pdv_operation_unique", { operationId: 1 }]

        ]) {

            const actual = indexes.find(
                index => index.name === name
            );

            if (

                !actual ||

                actual.unique !== true ||

                actual.sparse === true ||

                actual.partialFilterExpression ||

                JSON.stringify(actual.key) !==
                    JSON.stringify(key)

            ) {

                fail("NFCE_PDV_BINDING_INDEX_INVALID");
            }
        }
    }

    // =====================================
    // RECUPERAR OU CRIAR VINCULO UNICO
    // =====================================

    async function getBinding(
        sale,
        issuerCnpj,
        contingency
    ) {

        const filter = {

            store: sale.storeId,

            saleId: sale.saleId
        };

        let binding =
            await bindingModel.findOne(filter)
                .select("+contingencyContext")
                .lean();

        if (!binding) {

            guard();

            try {

                const issuedAt =
                    new Date(Date.now() - 10800000)
                        .toISOString()
                        .slice(0, 19) + "-03:00";

                const created = await bindingModel.create({

                    ...filter,

                    orderId: sale.orderId,

                    saleSnapshotHash:
                        sale.saleSnapshotHash,

                    issuerCnpj,

                    operationId: crypto.randomUUID(),

                    issuedAt,

                    emissionType:
                        contingency ? 9 : 1,

                    contingencyContext:

                        contingency

                            ? {

                                ...contingency,

                                startedAt: issuedAt
                            }

                            : null,

                    numericCode: String(
                        crypto.randomInt(10000000, 100000000)
                    ),

                    series: 1,

                    environment: "homologation",

                    experimental: true,

                    emissionEnabled: false
                });

                binding = created.toObject();

            } catch (error) {

                if (error.code !== 11000) throw error;

                binding =
                    await bindingModel.findOne(filter)
                .select("+contingencyContext")
                .lean();
            }
        }

        if (

            !binding ||

            String(binding.orderId) !== sale.orderId ||

            binding.saleSnapshotHash !==
                sale.saleSnapshotHash ||

            binding.issuerCnpj !== issuerCnpj ||

            binding.environment !== "homologation" ||

            binding.experimental !== true ||

            binding.emissionEnabled !== false

        ) {

            fail("NFCE_PDV_BINDING_CONFLICT");
        }

        assertBindingMode(

            binding,

            contingency
        );

        return binding;
    }

    // =====================================
    // CONFERIR SE A VENDA FOI ALTERADA
    // =====================================

    async function assertCurrentSale(sale) {

        guard();

        const current = await readPdvFiscalInput({

            storeId: sale.storeId,

            saleId: sale.saleId
        });

        if (

            current.saleSnapshotHash !==
                sale.saleSnapshotHash

        ) {

            fail("NFCE_PDV_SNAPSHOT_CHANGED");
        }
    }

    // =====================================
    // PREPARAR DOCUMENTO FISCAL
    // =====================================

    async function prepare({

        storeId,

        saleId,

        contingencyRequest

    }) {

        guard();

        storeId = identifier(storeId);
        saleId = identifier(saleId);

        const contingency =
            normalizeContingencyRequest(
                contingencyRequest
            );

        await ensureIndexes();

        const sale = await readPdvFiscalInput({
            storeId,
            saleId
        });

        const issuer = await FiscalSettings.findOne({

            store: storeId

        }).select("cnpj").lean();

        if (!issuer || !isValidCnpj(issuer.cnpj)) {

            fail("NFCE_PDV_ISSUER_INVALID");
        }

        const binding = await getBinding(

            sale,

            issuer.cnpj,

            contingency
        );

        const operationHash =
            bindingOperationHash(binding);

        const reserve = createMongoNumberingService({

            model: reservationModel
        });

        const reservation = await reserve({

            storeId,

            issuerCnpj: binding.issuerCnpj,

            environment: "homologation",

            offlineTest: true,

            series: binding.series,

            firstNumber: 1,

            operationId: binding.operationId,

            operationHash
        });

        function serialize(record, replayed) {

            return {

                saleId,

                orderId: sale.orderId,

                bindingId: String(binding._id),

                reservationId:
                    reservation.reservationId,

                documentId:
                    String(record.documentId),

                accessKey: record.accessKey,

                xmlHash: record.xmlHash,

                grossCents: sale.grossCents,

                discountCents: sale.discountCents,

                totalCents: sale.totalCents,

                changeCents: sale.changeCents,

                itemCount: sale.items.length,

                signatureVerified: true,

                persisted: true,

                replayed,

                ...(contingency

                    ? {

                        contingency: true,

                        emissionType: 9,

                        queued: true,

                        status: "pending_transmission",

                        automaticRetry: false
                    }

                    : {}),

                experimental: true,

                authorized: false,

                transmitted: false,

                emissionEnabled: false
            };
        }

        // =====================================
        // RECUPERAR DOCUMENTO JA PREPARADO
        // =====================================

        const existing = await documentModel.findOne({

            store: storeId,

            reservationId:
                reservation.reservationId

        }).select("+signedXml").lean();

        if (existing) {

            if (

                existing.operationId !==
                    binding.operationId ||

                existing.operationHash !==
                    operationHash ||

                existing.totalCents !==
                    sale.totalCents ||

                existing.signatureVerified !== true ||

                existing.schemaValidated !== true ||

                existing.status !== "signed_offline"

            ) {

                fail("NFCE_PDV_DOCUMENT_CONFLICT");
            }

            if (

                existing.accessKey?.[34] !==
                    (contingency ? "9" : "1")

            ) {

                fail("NFCE_PDV_EMISSION_MODE_CONFLICT");
            }

            if (contingency) {

                const persistedReservation =
                    await reservationModel.findOne({

                        _id: reservation.reservationId,

                        store: storeId

                    }).lean();

                verifyArchivedContingency(

                    binding,

                    persistedReservation,

                    existing
                );
            }

            verifySignedXml({

                ...existing,

                signed: true,

                xmlBytes: Buffer.byteLength(
                    existing.signedXml,
                    "utf8"
                )
            });

            if (

                paymentSummary(existing.signedXml)
                    .recipientCpf !==
                        (sale.recipientCpf ?? null)

            ) {

                fail("NFCE_PDV_RECIPIENT_MISMATCH");
            }

            await assertCurrentSale(sale);

            return serialize({

                ...existing,

                documentId: existing._id

            }, true);
        }

        // =====================================
        // ASSINAR OS DADOS REAIS DA VENDA
        // =====================================

        await assertCurrentSale(sale);

        const document = await signOfflineNfce({

            storeId,

            environment: "homologation",

            offlineTest: true,

            historicalTaxTest: true,

            returnArtifact: true,

            issuedAt: binding.issuedAt,

            series: binding.series,

            number: reservation.number,

            numericCode: binding.numericCode,

            items: sale.items,

            recipientCpf: sale.recipientCpf,

            payments: sale.payments,

            ...(contingency

                ? {

                    contingencyContext:
                        binding.contingencyContext
                }

                : {})
        });

        if (

            document.totalCents !== sale.totalCents ||

            document.grossCents !== sale.grossCents ||

            document.discountCents !== sale.discountCents ||

            (document.surchargeCents ?? 0) !==
                (sale.surchargeCents ?? 0) ||

            document.changeCents !== sale.changeCents ||

            document.itemCount !== sale.items.length

        ) {

            fail("NFCE_PDV_SIGNED_TOTAL_MISMATCH");
        }

        const summary = paymentSummary(
            document.signedXml
        );

        if (

            summary.recipientCpf !==
                (sale.recipientCpf ?? null) ||

            summary.gross !== String(sale.grossCents) ||

            summary.discount !== String(sale.discountCents) ||

            summary.surcharge !==
                String(sale.surchargeCents ?? 0) ||

            summary.invoice !== String(sale.totalCents) ||

            summary.change !== String(sale.changeCents) ||

            summary.payments.length !== sale.payments.length

        ) {

            fail("NFCE_PDV_SIGNED_PAYMENT_MISMATCH");
        }

        await assertCurrentSale(sale);

        guard();

        const archive = createNfceArchive({

            model: documentModel,

            reservationModel
        });

        const archived = await archive.archive({

            storeId,

            reservationId:
                reservation.reservationId,

            operationHash,

            document,

            experimentalContingencyTest:
                Boolean(contingency)
        });

        await assertCurrentSale(sale);

        return serialize(archived, false);
    }

    async function getQueueSummary({

        storeId,

        saleId

    }) {

        guard();

        storeId = identifier(storeId);

        saleId = identifier(saleId);

        const binding =
            await bindingModel.findOne({

                store: storeId,

                saleId

            }).select("+contingencyContext").lean();

        if (

            !binding ||

            binding.emissionType !== 9

        ) {

            return null;
        }

        const reservation =
            await reservationModel.findOne({

                store: storeId,

                operationId: binding.operationId

            }).lean();

        const document = reservation

            ? await documentModel.findOne({

                store: storeId,

                reservationId: reservation._id

            }).lean()

            : null;

        guard();

        return buildQueueSummary(

            binding,

            reservation,

            document
        );
    }

    return Object.freeze({

        prepare,

        getQueueSummary
    });
}

module.exports = {

    createPdvFiscalPreparation
};

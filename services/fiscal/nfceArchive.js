"use strict";

const {
    isApprovalEnvironment
} = require("../../config/environment");

const {
    verifySignedXml
} = require("./nfceXmlIntegrity");

function fail(code) {

    throw Object.assign(
        new Error(code),
        { code }
    );
}

function createNfceArchive({
    model,
    reservationModel
}) {

    function guard() {

        if (

            model.db !== reservationModel.db ||

            !isApprovalEnvironment(

                model.db,

                "FISCAL_CERTIFICATE_TEST_ENABLED"
            )

        ) {

            fail("FISCAL_APPROVAL_ENVIRONMENT_REQUIRED");
        }
    }

    function serialize(record) {

        return {

            documentId:
                String(record._id),

            reservationId:
                String(record.reservationId),

            accessKey:
                record.accessKey,

            xmlHash:
                record.xmlHash,

            totalCents:
                record.totalCents,

            signatureVerified:
                record.signatureVerified,

            schemaValidated:
                record.schemaValidated,

            qrCodePresent:
                record.qrCodePresent,

            persisted: true,

            numberReserved: true,

            authorized: false,

            transmitted: false,

            emissionEnabled: false
        };
    }

    async function archive({

        storeId,

        reservationId,

        operationHash,

        document,

        experimentalContingencyTest = false

    }) {

        guard();

        if (

            !/^[a-f0-9]{24}$/i.test(storeId || "") ||

            !/^[a-f0-9]{24}$/i.test(reservationId || "") ||

            !/^[a-f0-9]{64}$/.test(operationHash || "") ||

            document?.storeId !== storeId

        ) {

            fail("NFCE_ARCHIVE_INPUT_INVALID");
        }

        const reservation =
            await reservationModel.findOne({

                _id: reservationId,

                store: storeId

            }).lean();

        if (

            !reservation ||

            reservation.status !== "reserved" ||

            reservation.operationHash !== operationHash ||

            reservation.environment !== "homologation" ||

            reservation.documentModel !== 65 ||

            reservation.emissionEnabled !== false

        ) {

            fail("NFCE_ARCHIVE_RESERVATION_INVALID");
        }

        const key = document.accessKey || "";

        const contingency =
            experimentalContingencyTest === true;

        if (contingency) {

            const match =
                model.collection.name.match(
                    /^nfce_pdv_document_test_([a-f0-9]{24})$/
                );

            if (

                !match ||

                reservationModel.collection.name !==
                    "nfce_pdv_reservation_test_" + match[1]

            ) {

                fail("NFCE_PDV_EXPERIMENTAL_COLLECTION_REQUIRED");
            }

            require("./nfceContingency")
                .assertContingencyXml(

                    document,

                    document.signedXml
                );
        }

        if (

            !/^\d{44}$/.test(key) ||

            key.slice(0, 2) !== "33" ||

            key.slice(6, 20) !== reservation.issuerCnpj ||

            key.slice(20, 22) !== "65" ||

            Number(key.slice(22, 25)) !== reservation.series ||

            Number(key.slice(25, 34)) !== reservation.number ||

            key.slice(34, 35) !==
                (contingency ? "9" : "1")

        ) {

            fail("NFCE_ARCHIVE_KEY_MISMATCH");
        }

        // Conferir a assinatura antes de armazenar.

        const integrity =
            verifySignedXml(document);

        if (

            contingency &&

            integrity.qrCodePresent !== true

        ) {

            fail("NFCE_CONTINGENCY_QRCODE_REQUIRED");
        }

        guard();

        await model.createIndexes();

        const indexes =
            await model.collection.indexes();

        for (const expected of [

            {

                name: "signed_reservation_unique",

                key: { reservationId: 1 }
            },

            {

                name: "signed_access_key_unique",

                key: {

                    environment: 1,

                    accessKey: 1
                }
            }

        ]) {

            const actual = indexes.find(index =>

                index.name === expected.name
            );

            if (

                !actual ||

                actual.unique !== true ||

                actual.sparse === true ||

                actual.partialFilterExpression ||

                JSON.stringify(actual.key) !==
                    JSON.stringify(expected.key)

            ) {

                fail("NFCE_ARCHIVE_INDEX_INVALID");
            }
        }

        const data = {

            store: storeId,

            reservationId,

            operationId:
                reservation.operationId,

            operationHash,

            environment: "homologation",

            documentModel: 65,

            accessKey: document.accessKey,

            totalCents: document.totalCents,

            signedXml: document.signedXml,

            xmlHash: integrity.xmlHash,

            fingerprint256:
                document.fingerprint256,

            signatureVerified: true,

            schemaValidated: true,

            qrCodePresent:
                integrity.qrCodePresent,

            status: "signed_offline",

            authorized: false,

            transmitted: false,

            emissionEnabled: false
        };

        guard();

        try {

            const created =
                await model.create(data);

            guard();

            return serialize(created);

        } catch (error) {

            if (error.code !== 11000) {

                throw error;
            }

            // Operacao repetida:
            // recuperar somente o mesmo documento.

            const existing =
                await model.findOne({

                    reservationId,

                    store: storeId

                }).select("+signedXml").lean();

            if (

                !existing ||

                existing.accessKey !== data.accessKey ||

                existing.operationHash !== operationHash ||

                existing.xmlHash !== data.xmlHash ||

                existing.totalCents !== data.totalCents ||

                existing.fingerprint256 !== data.fingerprint256 ||

                existing.signedXml !== data.signedXml ||

                existing.signatureVerified !== true ||

                existing.schemaValidated !== true ||

                existing.status !== "signed_offline" ||

                existing.authorized !== false ||

                existing.transmitted !== false ||

                existing.emissionEnabled !== false

            ) {

                fail("NFCE_ARCHIVE_DOCUMENT_CONFLICT");
            }

            guard();

            return serialize(existing);
        }
    }

    return Object.freeze({
        archive
    });
}

module.exports = {

    createNfceArchive
};

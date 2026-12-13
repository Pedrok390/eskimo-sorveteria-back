"use strict";

const {
    isValidCnpj
} = require("../../utils/validateCnpj");

const MAX_NUMBER = 999999999;

const MAX_ATTEMPTS = 25;

// =====================================
// ERROS CONTROLADOS
// =====================================

function fail(code) {

    throw Object.assign(

        new Error(code),

        { code }
    );
}

// =====================================
// VALIDAR IDENTIDADE DA OPERACAO
// =====================================

function normalizeReservation(input) {

    if (

        !input ||

        input.environment !== "homologation" ||

        input.offlineTest !== true

    ) {

        fail("NFCE_NUMBERING_OFFLINE_REQUIRED");
    }

    if (

        typeof input.storeId !== "string" ||

        !/^[a-f0-9]{24}$/i.test(input.storeId) ||

        typeof input.issuerCnpj !== "string" ||

        !/^\d{14}$/.test(input.issuerCnpj) ||

        !isValidCnpj(input.issuerCnpj)

    ) {

        fail("NFCE_NUMBERING_ISSUER_INVALID");
    }

    if (

        !Number.isSafeInteger(input.series) ||

        input.series < 1 ||

        input.series > 889

    ) {

        fail("NFCE_NUMBERING_SERIES_INVALID");
    }

    if (

        !Number.isSafeInteger(input.firstNumber) ||

        input.firstNumber < 1 ||

        input.firstNumber > MAX_NUMBER

    ) {

        fail("NFCE_NUMBERING_INITIAL_INVALID");
    }

    if (

        typeof input.operationId !== "string" ||

        !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
            .test(input.operationId) ||

        typeof input.operationHash !== "string" ||

        !/^[a-f0-9]{64}$/.test(input.operationHash)

    ) {

        fail("NFCE_NUMBERING_OPERATION_INVALID");
    }

    return {

        store: input.storeId.toLowerCase(),

        issuerCnpj: input.issuerCnpj,

        environment: "homologation",

        documentModel: 65,

        series: input.series,

        firstNumber: input.firstNumber,

        operationId:
            input.operationId.toLowerCase(),

        operationHash: input.operationHash
    };
}

// =====================================
// RETORNAR RESERVA EXISTENTE
// =====================================

function serializeReservation(
    record,
    expected
) {

    if (

        String(record.store) !== expected.store ||

        record.issuerCnpj !== expected.issuerCnpj ||

        record.environment !== expected.environment ||

        record.documentModel !== expected.documentModel ||

        record.series !== expected.series ||

        record.operationId !== expected.operationId ||

        record.operationHash !== expected.operationHash

    ) {

        fail("NFCE_NUMBERING_OPERATION_CONFLICT");
    }

    if (

        !Number.isSafeInteger(record.number) ||

        record.number < 1 ||

        record.number > MAX_NUMBER ||

        record.status !== "reserved" ||

        record.emissionEnabled !== false

    ) {

        fail("NFCE_NUMBERING_RECORD_INVALID");
    }

    return {

        reservationId:
            String(record._id),

        storeId:
            expected.store,

        environment:
            "homologation",

        documentModel: 65,

        series:
            record.series,

        number:
            record.number,

        operationId:
            record.operationId,

        operationHash:
            record.operationHash,

        numberReserved: true,

        authorized: false,

        transmitted: false,

        emissionEnabled: false
    };
}

// =====================================
// SERVICO DE RESERVA
// =====================================

function createNumberingService({

    guard,

    ensureIndexes,

    findOperation,

    findLatest,

    insertReservation

}) {

    return async function reserve(input) {

        guard();

        const data =
            normalizeReservation(input);

        await ensureIndexes();

        const operationFilter = {

            store: data.store,

            environment: data.environment,

            documentModel: data.documentModel,

            operationId: data.operationId
        };

        const sequenceFilter = {

            issuerCnpj: data.issuerCnpj,

            environment: data.environment,

            documentModel: data.documentModel,

            series: data.series
        };

        for (

            let attempt = 0;

            attempt < MAX_ATTEMPTS;

            attempt++

        ) {

            guard();

            const existing =
                await findOperation(
                    operationFilter
                );

            if (existing) {

                guard();

                return serializeReservation(

                    existing,

                    data
                );
            }

            const latest =
                await findLatest(
                    sequenceFilter
                );

            if (

                latest &&

                (

                    !Number.isSafeInteger(
                        latest.number
                    ) ||

                    latest.number < 1 ||

                    latest.number > MAX_NUMBER
                )

            ) {

                fail("NFCE_NUMBERING_SEQUENCE_INVALID");
            }

            const number = latest

                ? latest.number + 1

                : data.firstNumber;

            if (number > MAX_NUMBER) {

                fail("NFCE_NUMBERING_EXHAUSTED");
            }

            if (

                latest &&

                data.firstNumber > number

            ) {

                fail("NFCE_NUMBERING_SEQUENCE_CONFLICT");
            }

            guard();

            try {

                const record =
                    await insertReservation({

                        ...operationFilter,

                        ...sequenceFilter,

                        number,

                        operationHash:
                            data.operationHash,

                        status: "reserved",

                        emissionEnabled: false
                    });

                guard();

                return serializeReservation(

                    record,

                    data
                );

            } catch (error) {

                // Outro processo pode ter reservado
                // este numero ou esta operacao.
                //
                // Reconsultar a sequencia sem
                // sobrescrever registros existentes.

                if (error.code !== 11000) {

                    throw error;
                }
            }
        }

        fail("NFCE_NUMBERING_CONTENTION");
    };
}

module.exports = {

    normalizeReservation,

    createNumberingService
};

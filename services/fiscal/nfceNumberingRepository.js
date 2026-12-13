"use strict";

const {
    isApprovalEnvironment
} = require("../../config/environment");

const {
    createNumberingService
} = require("./nfceNumbering");

// =====================================
// INDICES OBRIGATORIOS
// =====================================

const REQUIRED_INDEXES = [

    {
        name: "fiscal_number_unique",

        key: {

            issuerCnpj: 1,

            environment: 1,

            documentModel: 1,

            series: 1,

            number: 1
        }
    },

    {
        name: "fiscal_operation_unique",

        key: {

            store: 1,

            environment: 1,

            documentModel: 1,

            operationId: 1
        }
    }
];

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
// VALIDAR INDICES REAIS DO MONGODB
// =====================================

function validateNumberingIndexes(indexes) {

    if (!Array.isArray(indexes)) {

        fail("NFCE_NUMBERING_INDEXES_INVALID");
    }

    for (const expected of REQUIRED_INDEXES) {

        const actual = indexes.find(

            index => index.name === expected.name
        );

        if (

            !actual ||

            actual.unique !== true ||

            actual.sparse === true ||

            actual.partialFilterExpression ||

            JSON.stringify(actual.key) !==
                JSON.stringify(expected.key)

        ) {

            fail("NFCE_NUMBERING_INDEXES_INVALID");
        }
    }

    return true;
}

// =====================================
// REPOSITORIO MONGODB
// =====================================

function createMongoNumberingService({
    model
}) {

    if (

        !model ||

        typeof model.findOne !== "function" ||

        typeof model.create !== "function" ||

        typeof model.createIndexes !== "function" ||

        !model.db

    ) {

        fail("NFCE_NUMBERING_REPOSITORY_INVALID");
    }

    function guard() {

        if (

            !isApprovalEnvironment(

                model.db,

                "FISCAL_CERTIFICATE_TEST_ENABLED"
            )

        ) {

            fail("FISCAL_APPROVAL_ENVIRONMENT_REQUIRED");
        }
    }

    let indexPromise = null;

    async function ensureIndexes() {

        guard();

        if (!indexPromise) {

            indexPromise = (async () => {

                await model.createIndexes();

                guard();

            })().finally(() => {

                indexPromise = null;
            });
        }

        await indexPromise;

        guard();

        const indexes =
            await model.collection.indexes();

        validateNumberingIndexes(indexes);

        guard();
    }

    return createNumberingService({

        guard,

        ensureIndexes,

        async findOperation(filter) {

            guard();

            const record =
                await model.findOne(filter)
                    .lean()
                    .exec();

            guard();

            return record;
        },

        async findLatest(filter) {

            guard();

            const record =
                await model.findOne(filter)

                    .sort({ number: -1 })

                    .lean()

                    .exec();

            guard();

            return record;
        },

        async insertReservation(data) {

            guard();

            const record =
                await model.create(data);

            guard();

            return record.toObject();
        }
    });
}

module.exports = {

    validateNumberingIndexes,

    createMongoNumberingService
};

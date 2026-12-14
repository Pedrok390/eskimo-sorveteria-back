"use strict";

const mongoose = require("mongoose");

const {
    validateDispatchEnvironment
} = require("./ifoodDispatchEnvironment");

const {
    ifoodError,
    validateMerchantId
} = require("./ifoodPolicy");

const {
    createEventJournal
} = require("./ifoodEventSync");

const UUID =
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function normalizeObjectId(value) {

    if (!mongoose.isObjectIdOrHexString(value)) {

        throw ifoodError(
            "IFOOD_MANAGEMENT_IDENTIFIER_INVALID",
            400
        );
    }

    return new mongoose.Types.ObjectId(
        String(value)
    );
}

async function readIfoodManagementStatus({

    connection,

    storeId,

    orderId,

    env = process.env

}) {

    validateDispatchEnvironment(
        connection,
        env
    );

    const store =
        normalizeObjectId(storeId);

    const order =
        normalizeObjectId(orderId);

    // Consultar somente a tentativa vinculada
    // ao pedido e unidade autorizados.

    const attempt = await connection.db

        .collection("ifooddispatchattempts")

        .findOne({

            _id: order,

            store,

            provider: "ifood",

            environment: "test"

        }, {

            projection: {

                merchantId: 1,

                status: 1,

                providerOrderId: 1,

                feeInCents: 1,

                acceptedAt: 1,

                reviewReason: 1
            }
        });

    const base = {

        orderId: String(order),

        provider: "ifood",

        environment: "test",

        dispatchEnabled: false,

        cancellationEnabled: false
    };

    if (!attempt) {

        return {

            ...base,

            status: "not_requested",

            feeInCents: null,

            projection: null,

            reviewRequired: false
        };
    }

    validateMerchantId(
        attempt.merchantId
    );

    if (

        ![
            "dispatching",
            "accepted",
            "needs_review"
        ].includes(attempt.status) ||

        !Number.isSafeInteger(
            attempt.feeInCents
        ) ||

        attempt.feeInCents < 0

    ) {

        throw ifoodError(
            "IFOOD_MANAGEMENT_RECORD_INVALID",
            409
        );
    }

    let projection = null;

    let reviewRequired =

        attempt.status === "needs_review" ||

        Boolean(attempt.reviewReason);

    if (attempt.status === "accepted") {

        if (!UUID.test(attempt.providerOrderId || "")) {

            reviewRequired = true;

        } else {

            const journalCollection =
                connection.db.collection(
                    "ifooddeliveryeventjournal"
                );

            const eventFilter = {

                merchantId:
                    attempt.merchantId,

                orderId:
                    attempt.providerOrderId
                        .toLowerCase()
            };

            const existingEvent =
                await journalCollection.findOne(
                    eventFilter,
                    {
                        projection: {
                            _id: 1
                        }
                    }
                );

            if (existingEvent) {

                const journal =
                    createEventJournal(
                        connection
                    );

                const current =
                    await journal.getProjection(

                        eventFilter.merchantId,

                        eventFilter.orderId
                    );

                projection = {

                    status:
                        current.status,

                    cancellationConfirmed:

                        current.cancellationConfirmed
                            === true,

                    unknownEvents:

                        current.unknownEvents || 0
                };

                if (projection.unknownEvents > 0) {

                    reviewRequired = true;
                }
            }
        }
    }

    return {

        ...base,

        status: attempt.status,

        feeInCents:
            attempt.feeInCents,

        acceptedAt:
            attempt.acceptedAt || null,

        projection,

        reviewRequired
    };
}

module.exports = {
    readIfoodManagementStatus
};
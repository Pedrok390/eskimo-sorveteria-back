"use strict";

const { createHash } = require("node:crypto");

const {
    ifoodError
} = require("./ifoodPolicy");

const {
    prepareIfoodOrder
} = require("./ifoodOrderPayload");

const {
    validateDispatchEnvironment
} = require("./ifoodDispatchEnvironment");

const {
    getIfoodDispatchAttemptModel
} = require("../../models/ifoodDispatchAttempts");

function validObjectId(value) {

    return typeof value === "string" &&

        /^[a-f0-9]{24}$/i.test(value);
}

async function createIfoodDispatchService({

    connection,

    register,

    env = process.env

}) {

    validateDispatchEnvironment(connection, env);

    if (typeof register !== "function") {

        throw ifoodError(
            "IFOOD_TRANSPORT_INVALID",
            503
        );
    }

    const Attempt =
        getIfoodDispatchAttemptModel(connection);

    // Confirmar os indices antes de qualquer envio.

    await Attempt.createIndexes();

    async function dispatch({

        storeId,

        merchantId,

        order,

        quote,

        preparationSeconds = 0

    }) {

        validateDispatchEnvironment(
            connection,
            env
        );

        if (

            !validObjectId(storeId) ||

            !validObjectId(order?.orderId)

        ) {

            throw ifoodError(
                "IFOOD_DISPATCH_IDENTIFIER_INVALID",
                400
            );
        }

        const prepared = prepareIfoodOrder({

            merchantId,

            order,

            quote,

            preparationSeconds
        });

        const filter = {

            _id: order.orderId,

            store: storeId,

            merchantId: prepared.merchantId,

            quoteId: quote.quoteId
        };

        const existing =
            await Attempt.findOne(filter).lean();

        if (existing) {

            return existing;
        }

        const payloadHash =
            createHash("sha256")
                .update(
                    JSON.stringify(prepared.body)
                )
                .digest("hex");

        // Registrar a tentativa atomicamente.
        // Apenas a primeira solicitacao consegue
        // criar o documento.

        try {

            await Attempt.create({

                ...filter,

                provider: "ifood",

                environment: "test",

                status: "dispatching",

                payloadHash,

                feeInCents:
                    order.deliveryFeeInCents,

                dispatchStartedAt:
                    new Date()
            });

        } catch (error) {

            if (error.code !== 11000) {

                throw error;
            }

            const duplicate =
                await Attempt.findOne(filter)
                    .lean();

            if (duplicate) {

                return duplicate;
            }

            throw ifoodError(
                "IFOOD_DISPATCH_CONFLICT",
                409
            );
        }

        const claimFilter = {

            ...filter,

            status: "dispatching",

            payloadHash
        };

        let result;

        try {

            result = await register(prepared);

            if (

                typeof result?.providerOrderId !== "string" ||

                !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
                    .test(result.providerOrderId) ||

                result.providerHttpStatus !== 202

            ) {

                throw ifoodError(
                    "IFOOD_REGISTRATION_RESPONSE_INVALID"
                );
            }

        } catch (error) {

            const allowedCodes = [

                "IFOOD_REGISTRATION_UNCERTAIN",

                "IFOOD_REGISTRATION_NOT_CONFIRMED",

                "IFOOD_REGISTRATION_RESPONSE_INVALID"
            ];

            const reason =
                allowedCodes.includes(error.code)

                    ? error.code

                    : "IFOOD_DISPATCH_UNCERTAIN";

            const failed =
                await Attempt.findOneAndUpdate(

                    claimFilter,

                    {

                        $set: {

                            status:
                                "needs_review",

                            reviewReason:
                                reason,

                            providerHttpStatus:

                                Number.isInteger(
                                    error.providerStatus
                                )

                                    ? error.providerStatus

                                    : null
                        }
                    },

                    {

                        returnDocument: "after",

                        runValidators: true
                    }

                ).lean();

            if (!failed) {

                throw ifoodError(
                    "IFOOD_DISPATCH_STATE_CONFLICT",
                    409
                );
            }

            return failed;
        }

        // HTTP 202 significa solicitacao aceita.
        // Nao significa entregador ja encontrado.

        const accepted =
            await Attempt.findOneAndUpdate(

                claimFilter,

                {

                    $set: {

                        status: "accepted",

                        providerOrderId:
                            result.providerOrderId,

                        trackingUrl:
                            result.trackingUrl || null,

                        providerHttpStatus: 202,

                        acceptedAt:
                            new Date(),

                        reviewReason:

                            result.trackingUrl

                                ? null

                                : "IFOOD_TRACKING_URL_UNAVAILABLE"
                    }
                },

                {

                    returnDocument: "after",

                    runValidators: true
                }

            ).lean();

        if (!accepted) {

            throw ifoodError(
                "IFOOD_DISPATCH_STATE_CONFLICT",
                409
            );
        }

        return accepted;
    }

    return { dispatch };
}

module.exports = {
    createIfoodDispatchService
};

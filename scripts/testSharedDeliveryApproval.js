"use strict";

const assert = require("node:assert/strict");

const mongoose = require("mongoose");

const { randomUUID } = require("node:crypto");

const {

    URI,

    validateDispatchEnvironment

} = require(
    "../services/ifood/ifoodDispatchEnvironment"
);

const {

    findExistingDelivery

} = require(
    "../services/delivery/sharedDeliveryClaim"
);

const deliverySchema =
    require("../models/deliveries").schema;

globalThis.fetch = async () => {

    throw new Error(
        "Requisicoes externas proibidas neste teste"
    );
};

async function main() {

    assert.equal(

        process.env.MONGODB_URI,

        URI
    );

    assert.equal(
        process.env.NODE_ENV,
        "development"
    );

    const connection =
        await mongoose.createConnection(

            URI,

            {

                serverSelectionTimeoutMS: 5000
            }

        ).asPromise();

    let cleanupAllowed = false;

    const order = new mongoose.Types.ObjectId();

    const store = new mongoose.Types.ObjectId();

    try {

        validateDispatchEnvironment(
            connection,
            process.env
        );

        cleanupAllowed = true;

        const Delivery = connection.model(

            "SharedDeliveryApproval",

            deliverySchema,

            "deliveries"
        );

        await Delivery.createIndexes();

        const indexes = await Delivery.collection.indexes();

        assert.ok(

            indexes.some(index =>

                index.unique === true &&

                Object.keys(index.key).length === 1 &&

                index.key.order === 1
            ),

            "Indice unico compartilhado nao encontrado"
        );

        console.log(
            "[OK] Indice unico por pedido confirmado"
        );

        const base = {

            order,

            store,

            environment: "test",

            providerAccount: "approval-fixture",

            quoteId: "fixture-quote",

            quoteExpiresAt:
                new Date(Date.now() + 3600000),

            quotedFeeInCents: 1299,

            currency: "BRL",

            packageSize: "small",

            status: "dispatching",

            dispatchStartedAt: new Date()
        };

        // Tentar reservar o mesmo pedido
        // simultaneamente pelos dois prestadores.

        const results = await Promise.allSettled(

            ["uber_direct", "ifood"].map(provider =>

                Delivery.create({

                    ...base,

                    provider,

                    externalReference:
                        "approval:" + randomUUID(),

                    idempotencyKey:
                        randomUUID()
                })
            )
        );

        const successes = results.filter(

            result => result.status === "fulfilled"
        );

        const failures = results.filter(

            result => result.status === "rejected"
        );

        assert.equal(successes.length, 1);

        assert.equal(failures.length, 1);

        assert.equal(
            failures[0].reason.code,
            11000
        );

        console.log(

            "[OK] Dois prestadores concorrentes geraram apenas uma entrega"
        );

        assert.equal(

            await Delivery.countDocuments({

                order,

                store
            }),

            1
        );

        const winner = successes[0].value;

        const filter = {

            order,

            store,

            provider: winner.provider,

            providerAccount: winner.providerAccount,

            environment: "test"
        };

        const existing =
            await findExistingDelivery({

                Delivery,

                filter
            });

        assert.equal(

            String(existing._id),

            String(winner._id)
        );

        console.log(

            "[OK] Prestador original preservado"
        );

        await assert.rejects(

            findExistingDelivery({

                Delivery,

                filter: {

                    ...filter,

                    provider:

                        winner.provider === "ifood"

                            ? "uber_direct"

                            : "ifood"
                }
            }),

            {

                code: "DELIVERY_PROVIDER_CONFLICT"
            }
        );

        console.log(

            "[OK] Contratacao por outro prestador bloqueada"
        );

        console.log(

            "[OK] Nenhum provedor externo acionado"
        );

    } finally {

        try {

            if (cleanupAllowed) {

                await connection

                    .collection("deliveries")

                    .deleteMany({

                        order,

                        store
                    });

                console.log(

                    "[OK] Registros exclusivos do teste removidos"
                );
            }

        } finally {

            await connection.close();
        }
    }
}

main().catch(error => {

    console.error(

        "[ERRO]",

        error.name,

        error.message
    );

    process.exitCode = 1;
});

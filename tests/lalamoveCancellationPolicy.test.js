"use strict";

const test = require("node:test");

const assert = require("node:assert/strict");

const {

    canCancelDelivery,

    cancellationState

} = require(
    "../services/lalamove/lalamoveCancellationPolicy"
);

const {

    deriveSyncResult

} = require(
    "../services/lalamove/lalamoveSyncPolicy"
);

function fixture() {

    return {

        order: {

            _id: "synthetic-order",

            store: "synthetic-store",

            channel: "online",

            fulfillmentMethod: "delivery",

            paymentSchemaVersion: 2,

            paymentEnvironment: "test",

            paymentStatus: "paid",

            status: "preparing",

            stockReservation: {

                status: "consumed"
            },

            delivery: {

                provider: "lalamove",

                status: "pending",

                deliveryId: "123456789",

                quoteId: "synthetic-quote"
            }
        },

        delivery: {

            order: "synthetic-order",

            store: "synthetic-store",

            provider: "lalamove",

            environment: "test",

            providerDeliveryId: "123456789",

            quoteId: "synthetic-quote",

            status: "registered",

            providerStatus: "ASSIGNING_DRIVER",

            quotedFeeInCents: 838,

            reviewReason: null
        }
    };
}

test(
    "Busca ativa permite cancelamento",
    () => {

        assert.equal(

            canCancelDelivery(fixture()),

            true
        );
    }
);

for (const status of [

    "ON_GOING",

    "PICKED_UP",

    "COMPLETED",

    "CANCELED",

    "REJECTED",

    "EXPIRED"

]) {

    test(

        "Cancelamento bloqueado: " + status,

        () => {

            const f = fixture();

            f.delivery.providerStatus = status;

            assert.equal(

                canCancelDelivery(f),

                false
            );
        }
    );
}

for (const alteration of [

    { provider: "uber_direct" },

    { environment: "production" },

    { status: "needs_review" },

    { reviewReason: "previous_review" },

    { providerDeliveryId: "different" },

    { store: "different-store" },

    { quoteId: "different-quote" },

    { lalamoveCancellationRequestedAt: new Date() }

]) {

    test(

        "Entrega incompatível: " +
            Object.keys(alteration)[0],

        () => {

            const f = fixture();

            Object.assign(
                f.delivery,
                alteration
            );

            assert.equal(

                canCancelDelivery(f),

                false
            );
        }
    );
}

for (const alteration of [

    { paymentStatus: "refunded" },

    { paymentSchemaVersion: 1 },

    { fulfillmentMethod: "pickup" },

    { status: "completed" },

    { stockReservation: { status: "reserved" } }

]) {

    test(

        "Pedido incompatível: " +
            Object.keys(alteration)[0],

        () => {

            const f = fixture();

            Object.assign(
                f.order,
                alteration
            );

            assert.equal(

                canCancelDelivery(f),

                false
            );
        }
    );
}

test(
    "Intencao persistida nao equivale a cancelamento",
    () => {

        const f = fixture();

        f.delivery.lalamoveCancellationRequestedAt =
            new Date();

        assert.equal(

            cancellationState(f.delivery),

            "pending_review"
        );
    }
);

test(
    "Estado CANCELED confirma cancelamento",
    () => {

        const f = fixture();

        f.delivery.providerStatus = "CANCELED";

        assert.equal(

            cancellationState(f.delivery),

            "confirmed"
        );
    }
);

test(
    "Entrega normal nao apresenta estado de cancelamento",
    () => {

        assert.equal(

            cancellationState(
                fixture().delivery
            ),

            null
        );
    }
);

test(
    "Consulta confirma cancelamento anteriormente solicitado",
    () => {

        const f = fixture();

        Object.assign(f.delivery, {

            status: "needs_review",

            reviewReason:
                "lalamove_cancellation_pending",

            lalamoveCancellationRequestedAt:
                new Date()
        });

        const result = deriveSyncResult({

            ...f,

            result: {

                providerStatus: "CANCELED",

                currency: "BRL",

                feeInCents: 838
            }
        });

        assert.equal(

            result.reviewReason,

            "lalamove_cancellation_confirmed"
        );

        assert.equal(

            result.orderStatus,

            "preparing"
        );

        assert.equal(

            result.orderDeliveryStatus,

            "delivery_review"
        );
    }
);

test(
    "Busca ainda ativa preserva pendencia de cancelamento",
    () => {

        const f = fixture();

        Object.assign(f.delivery, {

            status: "needs_review",

            reviewReason:
                "lalamove_cancellation_pending",

            lalamoveCancellationRequestedAt:
                new Date()
        });

        const result = deriveSyncResult({

            ...f,

            result: {

                providerStatus: "ASSIGNING_DRIVER",

                currency: "BRL",

                feeInCents: 838
            }
        });

        assert.equal(

            result.reviewReason,

            "lalamove_cancellation_pending"
        );

        assert.equal(

            result.deliveryStatus,

            "needs_review"
        );
    }
);

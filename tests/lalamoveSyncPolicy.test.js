"use strict";

const test = require("node:test");

const assert = require("node:assert/strict");

const {

    deriveSyncResult,

    calculateWaiting

} = require(
    "../services/lalamove/lalamoveSyncPolicy"
);

function fixture() {

    return {

        delivery: {

            providerStatus:
                "ASSIGNING_DRIVER",

            status: "registered",

            reviewReason: null,

            quotedFeeInCents: 838
        },

        order: {

            status: "preparing",

            paymentStatus: "paid",

            stockReservation: {

                status: "consumed"
            }
        },

        result: {

            providerStatus:
                "ON_GOING",

            feeInCents: 838,

            currency: "BRL",

            reviewRequired: false
        }
    };
}

test(
    "Entregador encontrado",
    () => {

        const result =
            deriveSyncResult(fixture());

        assert.equal(

            result.orderDeliveryStatus,

            "pickup"
        );

        assert.equal(

            result.orderStatus,

            "preparing"
        );
    }
);

test(
    "Coleta atualiza pedido para saiu para entrega",
    () => {

        const f = fixture();

        f.result.providerStatus =
            "PICKED_UP";

        const result =
            deriveSyncResult(f);

        assert.equal(

            result.orderStatus,

            "out_for_delivery"
        );

        assert.equal(

            result.orderDeliveryStatus,

            "pickup_complete"
        );
    }
);

test(
    "Entrega concluida atualiza pedido",
    () => {

        const f = fixture();

        f.order.status =
            "out_for_delivery";

        f.result.providerStatus =
            "COMPLETED";

        assert.equal(

            deriveSyncResult(f).orderStatus,

            "completed"
        );
    }
);

test(
    "Consulta pode confirmar entrega concluida sem etapa intermediaria",
    () => {

        const f = fixture();

        f.result.providerStatus =
            "COMPLETED";

        assert.equal(

            deriveSyncResult(f).orderStatus,

            "completed"
        );
    }
);

test(
    "Desistencia antes da coleta reinicia busca",
    () => {

        const f = fixture();

        f.delivery.providerStatus =
            "ON_GOING";

        f.result.providerStatus =
            "ASSIGNING_DRIVER";

        const result =
            deriveSyncResult(f);

        assert.equal(

            result.orderDeliveryStatus,

            "pending"
        );

        assert.equal(

            result.reviewReason,

            null
        );
    }
);

test(
    "Desistencia apos coleta exige revisao",
    () => {

        const f = fixture();

        f.delivery.providerStatus =
            "PICKED_UP";

        f.order.status =
            "out_for_delivery";

        f.result.providerStatus =
            "ASSIGNING_DRIVER";

        const result =
            deriveSyncResult(f);

        assert.equal(

            result.deliveryStatus,

            "needs_review"
        );

        assert.equal(

            result.orderStatus,

            "out_for_delivery"
        );
    }
);

for (const status of [

    "CANCELED",

    "REJECTED",

    "EXPIRED"

]) {

    test(

        "Estado terminal exige revisao: " + status,

        () => {

            const f = fixture();

            f.result.providerStatus =
                status;

            const result =
                deriveSyncResult(f);

            assert.equal(

                result.deliveryStatus,

                "needs_review"
            );

            assert.equal(

                result.orderDeliveryStatus,

                "delivery_review"
            );

            assert.equal(

                result.orderStatus,

                "preparing"
            );
        }
    );
}

test(
    "Entrega terminal nao pode ser reaberta",
    () => {

        const f = fixture();

        f.delivery.providerStatus =
            "CANCELED";

        f.result.providerStatus =
            "ASSIGNING_DRIVER";

        const result =
            deriveSyncResult(f);

        assert.equal(

            result.providerStatus,

            "CANCELED"
        );

        assert.equal(

            result.reviewReason,

            "lalamove_terminal_status_conflict"
        );
    }
);

test(
    "Status desconhecido nao avanca pedido",
    () => {

        const f = fixture();

        f.result.providerStatus =
            "UNKNOWN_STATUS";

        const result =
            deriveSyncResult(f);

        assert.equal(

            result.deliveryStatus,

            "needs_review"
        );

        assert.equal(

            result.providerStatus,

            "ASSIGNING_DRIVER"
        );
    }
);

test(
    "Frete divergente exige revisao",
    () => {

        const f = fixture();

        f.result.feeInCents =
            1000;

        assert.equal(

            deriveSyncResult(f).reviewReason,

            "lalamove_provider_fee_changed"
        );
    }
);

test(
    "Pagamento alterado impede conclusao automatica",
    () => {

        const f = fixture();

        f.order.paymentStatus =
            "refunded";

        f.result.providerStatus =
            "COMPLETED";

        const result =
            deriveSyncResult(f);

        assert.equal(

            result.orderStatus,

            "preparing"
        );

        assert.equal(

            result.deliveryStatus,

            "needs_review"
        );
    }
);

test(
    "Pendencia anterior nao e apagada automaticamente",
    () => {

        const f = fixture();

        f.delivery.status =
            "needs_review";

        f.delivery.reviewReason =
            "previous_review";

        assert.equal(

            deriveSyncResult(f).reviewReason,

            "previous_review"
        );
    }
);

const NOW = 1800000000000;

for (const [

    minutes,

    warning

] of [

    [0, null],

    [4, null],

    [5, "warning"],

    [9, "warning"],

    [10, "critical"],

    [20, "critical"]

]) {

    test(

        "Indicador de espera: " + minutes + " minutos",

        () => {

            const result = calculateWaiting({

                now: NOW,

                delivery: {

                    providerStatus:
                        "ASSIGNING_DRIVER",

                    status:
                        "registered",

                    dispatchStartedAt:

                        new Date(
                            NOW - minutes * 60000
                        )
                }
            });

            assert.equal(

                result.waitingMinutes,

                minutes
            );

            assert.equal(

                result.warning,

                warning
            );
        }
    );
}

test(
    "Entregador encontrado encerra alerta",
    () => {

        const result = calculateWaiting({

            now: NOW,

            delivery: {

                providerStatus:
                    "ON_GOING",

                status:
                    "registered",

                dispatchStartedAt:
                    new Date(NOW - 1200000)
            }
        });

        assert.equal(

            result.warning,

            null
        );
    }
);

test(
    "Data futura nao gera alerta incorreto",
    () => {

        const result = calculateWaiting({

            now: NOW,

            delivery: {

                providerStatus:
                    "ASSIGNING_DRIVER",

                status:
                    "registered",

                dispatchStartedAt:
                    new Date(NOW + 60000)
            }
        });

        assert.equal(

            result.waitingMinutes,

            null
        );
    }
);

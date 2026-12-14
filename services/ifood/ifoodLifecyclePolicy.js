"use strict";

const { ifoodError } = require("./ifoodPolicy");

// Eventos efetivamente observados na aprovacao.
// Eventos desconhecidos nao alteram o estado.

const EVENTS = Object.freeze({

    PLC: {

        fullCode: "PLACED",

        status: "placed",

        rank: 1
    },

    CFM: {

        fullCode: "CONFIRMED",

        status: "confirmed",

        rank: 2
    },

    ADR: {

        fullCode: "ASSIGN_DRIVER",

        status: "driver_assigned",

        rank: 3
    },

    GTO: {

        fullCode: "GOING_TO_ORIGIN",

        status: "going_to_origin",

        rank: 4
    },

    CAN: {

        fullCode: "CANCELLED",

        status: "cancelled",

        rank: 100
    }
});

function projectIfoodEvents(events) {

    if (!Array.isArray(events)) {

        throw ifoodError(
            "IFOOD_EVENTS_INVALID"
        );
    }

    let status = "accepted";

    let rank = 0;

    let cancelledAt = null;

    let unknownEvents = 0;

    for (const event of events) {

        if (

            !event ||

            typeof event.code !== "string" ||

            !Object.hasOwn(EVENTS, event.code)

        ) {

            unknownEvents++;

            continue;
        }

        const mapping = EVENTS[event.code];

        const timestamp =
            Date.parse(event.createdAt);

        if (

            mapping.fullCode !== event.fullCode ||

            !Number.isFinite(timestamp)

        ) {

            unknownEvents++;

            continue;
        }

        if (

            mapping.status === "cancelled" &&

            (

                cancelledAt === null ||

                timestamp < Date.parse(cancelledAt)

            )

        ) {

            cancelledAt =
                new Date(timestamp).toISOString();
        }

        if (mapping.rank >= rank) {

            status = mapping.status;

            rank = mapping.rank;
        }
    }

    return {

        status,

        cancelledAt,

        cancellationConfirmed:
            status === "cancelled",

        unknownEvents
    };
}

function buildIfoodCancellationPayload({

    reasons,

    cancellationCode,

    reason

}) {

    if (

        typeof cancellationCode !== "string" ||

        !/^\d{1,9}$/.test(cancellationCode) ||

        !Array.isArray(reasons) ||

        !reasons.some(item =>

            item?.cancelCodeId === cancellationCode
        ) ||

        typeof reason !== "string" ||

        !reason.trim() ||

        reason.length > 150 ||

        /[\u0000-\u001f\u007f]/.test(reason)

    ) {

        throw ifoodError(

            "IFOOD_CANCELLATION_INVALID",

            400
        );
    }

    // O teste real confirmou que cancellationCode
    // precisa ser enviado como string.

    return {

        reason: reason.trim(),

        cancellationCode
    };
}

module.exports = {

    projectIfoodEvents,

    buildIfoodCancellationPayload
};

"use strict";

const {
    validateMerchantId,
    ifoodError
} = require("./ifoodPolicy");

const {
    projectIfoodEvents
} = require("./ifoodLifecyclePolicy");

const UUID =
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function normalizeEvent(event, merchantId) {

    if (
        !UUID.test(event?.id || "") ||
        !UUID.test(event.orderId || "") ||
        event.merchantId !== merchantId ||
        typeof event.code !== "string" ||
        !/^[A-Z0-9_]{1,40}$/.test(event.code) ||
        typeof event.fullCode !== "string" ||
        !/^[A-Z0-9_]{1,100}$/.test(event.fullCode) ||
        typeof event.createdAt !== "string" ||
        !Number.isFinite(Date.parse(event.createdAt))
    ) {
        throw ifoodError(
            "IFOOD_EVENT_INVALID",
            409
        );
    }

    // Nao persistir metadata com dados pessoais.

    return {
        id: event.id.toLowerCase(),
        merchantId,
        orderId: event.orderId.toLowerCase(),
        code: event.code,
        fullCode: event.fullCode,
        createdAt:
            new Date(event.createdAt).toISOString()
    };
}

function createEventSync({
    merchantId,
    poll,
    acknowledge,
    persist,
    isKnownOrder
}) {

    const id =
        validateMerchantId(merchantId);

    let running = false;

    async function syncOnce() {

        if (running) {
            throw ifoodError(
                "IFOOD_SYNC_ALREADY_RUNNING",
                409
            );
        }

        running = true;

        try {

            const events = await poll(id);

            if (
                !Array.isArray(events) ||
                events.length > 2000
            ) {
                throw ifoodError(
                    "IFOOD_EVENT_RESPONSE_INVALID"
                );
            }

            const normalized = events.map(
                event => normalizeEvent(event, id)
            );

            const received = new Map();

            for (const event of normalized) {

                const previous =
                    received.get(event.id);

                if (
                    previous &&
                    JSON.stringify(previous) !==
                        JSON.stringify(event)
                ) {
                    throw ifoodError(
                        "IFOOD_EVENT_ID_CONFLICT",
                        409
                    );
                }

                received.set(event.id, event);
            }

            const ordered = [...received.values()]
                .sort(
                    (a, b) =>
                        Date.parse(a.createdAt) -
                        Date.parse(b.createdAt)
                );

            // Ambiente de aprovacao:
            // nao consumir eventos de pedidos
            // desconhecidos por este projeto.

            for (const event of ordered) {

                if (
                    !await isKnownOrder(
                        event.merchantId,
                        event.orderId
                    )
                ) {
                    throw ifoodError(
                        "IFOOD_UNKNOWN_TEST_ORDER",
                        409
                    );
                }
            }

            for (const event of ordered) {

                // A persistencia precisa terminar
                // antes de confirmar o recebimento.

                await persist(event);
            }

            if (ordered.length > 0) {

                await acknowledge(
                    ordered.map(event => ({
                        id: event.id
                    }))
                );
            }

            return {
                received: events.length,
                persisted: ordered.length,
                acknowledged: ordered.length
            };

        } finally {

            running = false;
        }
    }

    return { syncOnce };
}

function createEventJournal(connection) {

    const collection = connection.collection(
        "ifooddeliveryeventjournal"
    );

    async function persist(event) {

        const id =
            event.merchantId + ":" + event.id;

        const record = {
            ...event,
            _id: id
        };

        try {

            await collection.updateOne(
                { _id: id },

                {
                    $setOnInsert: record
                },

                {
                    upsert: true,
                    writeConcern: {
                        w: "majority"
                    }
                }
            );

        } catch (error) {

            if (error.code !== 11000) {
                throw error;
            }
        }

        const saved = await collection.findOne({
            _id: id
        });

        if (
            !saved ||
            Object.keys(record).some(
                key => saved[key] !== record[key]
            )
        ) {
            throw ifoodError(
                "IFOOD_EVENT_PERSISTENCE_CONFLICT",
                409
            );
        }
    }

    async function getProjection(
        merchantId,
        orderId
    ) {

        validateMerchantId(merchantId);

        if (!UUID.test(orderId || "")) {

            throw ifoodError(
                "IFOOD_ORDER_ID_INVALID",
                400
            );
        }

        const events = await collection.find({
            merchantId,
            orderId
        }).sort({
            createdAt: 1,
            id: 1
        }).toArray();

        // Recalcular a partir do historico,
        // sem depender da ordem de chegada.

        return projectIfoodEvents(events);
    }

    return {
        persist,
        getProjection
    };
}

module.exports = {
    normalizeEvent,
    createEventSync,
    createEventJournal
};

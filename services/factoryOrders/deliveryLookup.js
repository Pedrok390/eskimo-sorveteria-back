const { isLiveBusinessDatabase } = require("../../config/environment");

const { factoryRealEmailTestEnvironment } = require("../../utils/factoryOrders/emailPolicy");

function validateFactoryDeliveryResponse(
    data,
    dispatch
) {

    if (

        !data ||

        data.id !== dispatch.providerId ||

        data.subject !== dispatch.snapshot?.subject ||

        !Array.isArray(data.to) ||

        !data.to.some(email =>

            String(email).trim().toLowerCase() ===

            String(dispatch.snapshot?.recipient || "")
                .trim().toLowerCase()
        )

    ) {

        throw new Error("PROVIDER_RESPONSE_MISMATCH");
    }

    const event =
        String(data.last_event || "")
            .trim()
            .toLowerCase();

    if (!/^[a-z_]{1,80}$/.test(event)) {

        throw new Error("INVALID_DELIVERY_EVENT");
    }

    return event;
}

function factoryDeliveryLookupEnabled() {

    const mongoose =
        require("mongoose");

    const database =
        mongoose.connection.name || "";

    if (
        !factoryRealEmailTestEnvironment() &&
        !isLiveBusinessDatabase(mongoose.connection)
    ) {
        return false;
    }

    return (

        process.env.FACTORY_ORDER_EMAIL_STATUS_ENABLED
            === "true" &&

        process.env.FACTORY_ORDER_EMAIL_DATABASE
            === database &&

        Boolean(
            process.env.FACTORY_ORDER_EMAIL_STATUS_API_KEY
        )
    );
}

async function retrieveFactoryDelivery(
    providerId
) {

    const { Resend } = require("resend");

    const resend = new Resend(
        process.env.FACTORY_ORDER_EMAIL_STATUS_API_KEY
    );

    let timer;

    try {

        const timeout = new Promise(
            (resolve, reject) => {

                timer = setTimeout(() => {

                    reject(
                        new Error("PROVIDER_TIMEOUT")
                    );

                }, 10000);
            }
        );

        const result = await Promise.race([

            resend.emails.get(providerId),

            timeout
        ]);

        if (result?.error || !result?.data) {

            throw new Error(
                "PROVIDER_LOOKUP_FAILED"
            );
        }

        return result.data;

    } finally {

        clearTimeout(timer);
    }
}

module.exports = { validateFactoryDeliveryResponse, factoryDeliveryLookupEnabled, retrieveFactoryDelivery };


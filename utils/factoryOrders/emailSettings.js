function factoryEmailValidationError(message) {

    return Object.assign(
        new Error(message),
        { statusCode: 400 }
    );
}

function normalizeFactoryEmail(value) {

    if (
        typeof value !== "string" ||
        /[\r\n\u0000-\u001f\u007f]/.test(value)
    ) {
        throw factoryEmailValidationError(
            "Endereço de e-mail inválido."
        );
    }

    const email = value.trim();

    if (!email) return "";

    if (
        email.length > 254 ||

        !/^[a-zA-Z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/
            .test(email)
    ) {

        throw factoryEmailValidationError(
            "Endereço de e-mail inválido."
        );
    }

    const [local, domain] = email.split("@");

    if (
        local.length > 64 ||

        local.startsWith(".") ||

        local.endsWith(".") ||

        local.includes("..") ||

        domain.split(".").some(label =>
            label.length > 63 ||

            label.startsWith("-") ||

            label.endsWith("-")
        )
    ) {

        throw factoryEmailValidationError(
            "Endereço de e-mail inválido."
        );
    }

    return local + "@" + domain.toLowerCase();
}

function factoryEmailScope(req) {

    if (
        !(

            req.currentUser?.role === "owner" ||

            (

                req.currentUser?.role === "employee" &&

                req.factoryPurchaseOperational === true
            )
        ) ||

        !req.currentUser?._id ||

        !req.store?._id ||

        !req.supplier?._id ||

        req.supplier.type !== "factory" ||

        String(req.supplier.store) !==
            String(req.store._id)
    ) {

        return null;
    }

    return {

        _id: req.supplier._id,

        store: req.store._id,

        type: "factory"
    };
}

function serializeFactoryEmailSettings(
    req,
    supplier
) {

    const stored =
        supplier.factoryOrderEmail || {};

    const recipient =
        stored.recipient || "";

    const storeName =
        String(req.store.name || "")
            .trim();

    return {

        storeId:
            String(req.store._id),

        supplierId:
            String(supplier._id),

        supplierActive:
            supplier.active === true,

        suggestedRecipient:
            supplier.email || "",

        settings: {

            recipient,

            cc:
                stored.cc || [],

            replyTo:
                stored.replyTo || "",

            revision:
                stored.revision ?? 0,

            updatedAt:
                stored.updatedAt || null
        },

        configured:
            Boolean(recipient),

        messageTemplate: {

            subject:
                "Pedido " + storeName,

            text:
                "Segue anexo pedido da " +
                storeName
        }
    };
}

module.exports = {
    factoryEmailValidationError,
    normalizeFactoryEmail,
    factoryEmailScope,
    serializeFactoryEmailSettings
};


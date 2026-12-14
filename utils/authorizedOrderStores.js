"use strict";

function validId(value) {

    return (
        typeof value === "string" &&
        /^[a-f0-9]{24}$/i.test(value)
    );
}

function orderAccessError(statusCode, message) {

    return Object.assign(
        new Error(message),
        { statusCode }
    );
}

async function getAuthorizedOrderStores(
    user,
    Store = require("../models/stores")
) {

    if (

        user?.active !== true ||

        !validId(String(user._id || ""))

    ) {

        throw orderAccessError(
            403,
            "Usuário sem acesso."
        );
    }

    const filter = {
        active: true
    };

    if (user.role === "owner") {

        filter.owners = user._id;

    } else if (user.role === "employee") {

        if (!validId(String(user.store || ""))) {

            return [];
        }

        filter._id = user.store;

    } else {

        throw orderAccessError(
            403,
            "Acesso não autorizado."
        );
    }

    const stores = await Store.find(filter)
        .select("_id")
        .lean();

    return stores.map(store =>
        String(store._id)
    );
}

function restrictOrderStore(storeIds, requested) {

    if (requested === undefined) {

        return {
            $in: storeIds
        };
    }

    if (!validId(requested)) {

        throw orderAccessError(
            400,
            "Identificador da loja inválido."
        );
    }

    const id = requested.toLowerCase();

    if (!storeIds.includes(id)) {

        throw orderAccessError(
            403,
            "Você não possui acesso a esta loja."
        );
    }

    return id;
}

module.exports = {

    validId,

    getAuthorizedOrderStores,

    restrictOrderStore
};

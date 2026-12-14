
"use strict";

const Client = require("../models/clients");

const {
    MAX_ADDRESSES,
    validateProfile,
    validateAddress,
    isAddressId
} = require("../utils/customerAccountValidation");

function serializeClient(client) {

    return {
        _id: client._id,
        name: client.name,
        email: client.email,
        phone: client.phone,
        addresses: client.addresses,
        createdAt: client.createdAt
    };
}

function accountFilter(req) {

    const version = req.client.passwordVersion ?? 0;

    const filter = {
        _id: req.client._id,
        active: true
    };

    if (version === 0) {

        filter.$or = [
            { passwordVersion: 0 },
            { passwordVersion: null }
        ];

    } else {

        filter.passwordVersion = version;
    }

    return filter;
}

function rejectValidation(res, validation) {

    return res.status(400).send({
        code: validation.code,
        message: validation.message
    });
}

function invalidAddressId(res) {

    return res.status(400).send({
        code: "CUSTOMER_ADDRESS_ID_INVALID",
        message: "ID do endereço inválido."
    });
}

function addressNotFound(res) {

    return res.status(404).send({
        code: "CUSTOMER_ADDRESS_NOT_FOUND",
        message: "Endereço não encontrado."
    });
}

const UPDATE_OPTIONS = Object.freeze({
    returnDocument: "after",
    runValidators: true
});

// =====================================
// ATUALIZAR PERFIL
// =====================================

module.exports.updateMyData = async (req, res, next) => {

    try {

        const validation = validateProfile(req.body);

        if (!validation.valid) {

            return rejectValidation(res, validation);
        }

        const client = await Client.findOneAndUpdate(

            accountFilter(req),

            {
                $set: validation.data
            },

            UPDATE_OPTIONS
        );

        if (!client) {

            return res.status(401).send({
                code: "CUSTOMER_SESSION_INVALID",
                message: "Sessão inválida. Entre novamente."
            });
        }

        return res.send(
            serializeClient(client)
        );

    } catch (error) {

        return next(error);
    }
};

// =====================================
// CADASTRAR ENDERECO
// =====================================

module.exports.addMyAddress = async (req, res, next) => {

    try {

        const validation = validateAddress(req.body);

        if (!validation.valid) {

            return rejectValidation(res, validation);
        }

        // A quantidade e conferida na mesma
        // operacao que adiciona o endereco.

        const client = await Client.findOneAndUpdate(

            {
                ...accountFilter(req),

                $expr: {
                    $lt: [
                        {
                            $size: {
                                $ifNull: ["$addresses", []]
                            }
                        },
                        MAX_ADDRESSES
                    ]
                }
            },

            {
                $push: {
                    addresses: validation.data
                }
            },

            UPDATE_OPTIONS
        );

        if (!client) {

            return res.status(409).send({
                code: "CUSTOMER_ADDRESS_LIMIT_OR_CONFLICT",
                message:
                    "Não foi possível adicionar o endereço. " +
                    "O limite é de " + MAX_ADDRESSES +
                    " endereços por conta."
            });
        }

        return res.status(201).send(
            serializeClient(client)
        );

    } catch (error) {

        return next(error);
    }
};

// =====================================
// EDITAR ENDERECO
// =====================================

module.exports.updateMyAddress = async (req, res, next) => {

    try {

        const { addressId } = req.params;

        if (!isAddressId(addressId)) {

            return invalidAddressId(res);
        }

        const validation = validateAddress(req.body);

        if (!validation.valid) {

            return rejectValidation(res, validation);
        }

        const fields = {};

        for (const [key, value] of Object.entries(
            validation.data
        )) {

            fields["addresses.$." + key] = value;
        }

        const client = await Client.findOneAndUpdate(

            {
                ...accountFilter(req),

                "addresses._id": addressId
            },

            {
                $set: fields
            },

            UPDATE_OPTIONS
        );

        if (!client) {

            return addressNotFound(res);
        }

        return res.send(
            serializeClient(client)
        );

    } catch (error) {

        return next(error);
    }
};

// =====================================
// EXCLUIR ENDERECO
// =====================================

module.exports.deleteMyAddress = async (req, res, next) => {

    try {

        const { addressId } = req.params;

        if (!isAddressId(addressId)) {

            return invalidAddressId(res);
        }

        const client = await Client.findOneAndUpdate(

            {
                ...accountFilter(req),

                "addresses._id": addressId
            },

            {
                $pull: {
                    addresses: {
                        _id: addressId
                    }
                }
            },

            UPDATE_OPTIONS
        );

        if (!client) {

            return addressNotFound(res);
        }

        return res.send(
            serializeClient(client)
        );

    } catch (error) {

        return next(error);
    }
};

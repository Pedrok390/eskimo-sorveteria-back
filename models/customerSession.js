"use strict";

const mongoose = require("mongoose");

const customerSessionSchema =
    new mongoose.Schema({

        _id: {

            type: String,

            required: true
        },

        customer: {

            type:
                mongoose.Schema.Types.ObjectId,

            ref: "Client",

            required: true
        },

        createdAt: {

            type: Date,

            required: true
        },

        expiresAt: {

            type: Date,

            required: true
        },

        passwordVersion: {
            type: Number,
            default: 0,
            min: 0
        },

        revokedAt: {

            type: Date,

            default: null
        }

    }, {

        versionKey: false
    });

// Limpeza automatica das sessoes expiradas.

customerSessionSchema.index(

    {

        expiresAt: 1
    },

    {

        expireAfterSeconds: 0
    }
);

// Preparar consultas futuras por cliente.

customerSessionSchema.index({

    customer: 1,

    revokedAt: 1
});

module.exports = mongoose.model(

    "CustomerSession",

    customerSessionSchema
);

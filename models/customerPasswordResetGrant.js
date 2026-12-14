"use strict";

const mongoose = require("mongoose");

const schema = new mongoose.Schema({

    _id: {

        type: String,

        required: true
    },

    customer: {

        type: mongoose.Schema.Types.ObjectId,

        ref: "Client",

        required: true
    },

    passwordVersion: {

        type: Number,

        required: true
    },

    expiresAt: {

        type: Date,

        required: true
    }

}, {

    versionKey: false
});

schema.index(

    { expiresAt: 1 },

    { expireAfterSeconds: 0 }
);

schema.index({

    customer: 1
});

module.exports = mongoose.model(

    "CustomerPasswordResetGrant",

    schema
);

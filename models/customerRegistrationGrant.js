"use strict";

const mongoose = require("mongoose");

const schema = new mongoose.Schema({

    _id: {

        type: String,

        required: true
    },

    email: {

        type: String,

        required: true,

        lowercase: true,

        trim: true
    },

    verifiedAt: {

        type: Date,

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

    email: 1
});

module.exports = mongoose.model(

    "CustomerRegistrationGrant",

    schema
);

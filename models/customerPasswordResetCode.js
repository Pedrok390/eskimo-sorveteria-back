"use strict";

const mongoose = require("mongoose");
const LoginCode = require("./loginCode");

const schema = LoginCode.schema.clone();

module.exports = mongoose.model(
    "CustomerPasswordResetCode",
    schema
);

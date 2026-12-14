"use strict";

const mongoose = require("mongoose");
const LoginCode = require("./loginCode");

// Reutilizar a estrutura ja validada,
// mantendo uma colecao independente.

const schema = LoginCode.schema.clone();

const RegistrationCode = mongoose.model(

    "CustomerRegistrationCode",

    schema,

    "customerregistrationcodes"
);

if (

    RegistrationCode.collection.name ===
        LoginCode.collection.name

) {

    throw new Error(
        "Colecao de cadastro deve ser independente."
    );
}

module.exports = RegistrationCode;

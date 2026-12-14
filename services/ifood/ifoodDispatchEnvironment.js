"use strict";

const { ifoodError } = require("./ifoodPolicy");

const DATABASE = "eskimo_approval_test";

const URI =
    "mongodb://127.0.0.1:27017/eskimo_approval_test";

function validateDispatchEnvironment(
    connection,
    env = process.env
) {

    if (

        env.NODE_ENV !== "development" ||

        env.APPROVAL_DATABASE !== DATABASE ||

        env.MONGODB_URI !== URI ||

        env.IFOOD_ENV !== "sandbox" ||

        env.IFOOD_DELIVERY_TEST_ENABLED !== "false" ||

        connection?.readyState !== 1 ||

        connection.name !== DATABASE ||

        connection.host !== "127.0.0.1"

    ) {

        throw ifoodError(
            "IFOOD_DISPATCH_ENVIRONMENT_INVALID",
            503
        );
    }
}

module.exports = {

    DATABASE,
    URI,
    validateDispatchEnvironment
};

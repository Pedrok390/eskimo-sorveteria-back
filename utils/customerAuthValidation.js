"use strict";

const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_BYTES = 72;

function normalizeEmail(value) {

    if (typeof value !== "string") {

        return "";
    }

    return value
        .trim()
        .toLowerCase();
}

function isValidEmail(value) {

    const email = normalizeEmail(value);

    if (
        !email ||
        email.length > 254
    ) {

        return false;
    }

    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(
        email
    );
}

function normalizePhone(value) {

    if (
        typeof value !== "string" ||
        value.length > 40
    ) {

        return "";
    }

    if (!/^[\d\s()+.-]+$/.test(value)) {

        return "";
    }

    let phone = value.replace(/\D/g, "");

    if (
        phone.length === 13 &&
        phone.startsWith("55")
    ) {

        phone = phone.slice(2);
    }

    return phone;
}

function isValidPassword(
    value,
    isSignup = false
) {

    if (
        typeof value !== "string" ||
        !value.length
    ) {

        return false;
    }

    if (
        Buffer.byteLength(value, "utf8") >
        PASSWORD_MAX_BYTES
    ) {

        return false;
    }

    if (
        isSignup &&
        value.length < PASSWORD_MIN_LENGTH
    ) {

        return false;
    }

    return true;
}

function failure(message) {

    return {

        valid: false,

        message
    };
}

function success(data) {

    return {

        valid: true,

        data
    };
}

function validateCustomerAuthInput(
    operation,
    body
) {

    const operations = [

        "check",
        "signup",
        "password",
        "sendCode",
        "verifyCode"
    ];

    if (!operations.includes(operation)) {

        return failure(
            "Operacao invalida."
        );
    }

    if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body)
    ) {

        return failure(
            "Dados invalidos."
        );
    }

    const email = normalizeEmail(
        body.email
    );

    if (!isValidEmail(email)) {

        return failure(
            "Informe um e-mail valido."
        );
    }

    if (
        operation === "check" ||
        operation === "sendCode"
    ) {

        return success({ email });
    }

    if (operation === "verifyCode") {

        if (
            typeof body.code !== "string" ||
            !/^\d{6}$/.test(body.code)
        ) {

            return failure(
                "O codigo deve conter 6 numeros."
            );
        }

        return success({

            email,

            code: body.code
        });
    }

    const password = body.password;

    if (
        !isValidPassword(
            password,
            operation === "signup"
        )
    ) {

        return failure(

            operation === "signup"

                ? "A senha deve ter pelo menos 8 caracteres e no maximo 72 bytes."

                : "Senha invalida."
        );
    }

    if (operation === "password") {

        return success({

            email,

            password
        });
    }

    const name =
        typeof body.name === "string"

            ? body.name
                .trim()
                .replace(/\s+/g, " ")

            : "";

    if (
        name.length < 3 ||
        name.length > 120
    ) {

        return failure(
            "Informe um nome valido."
        );
    }

    const phone = normalizePhone(
        body.phone
    );

    if (!/^\d{11}$/.test(phone)) {

        return failure(
            "Informe um celular valido com DDD."
        );
    }

    return success({

        name,

        email,

        password,

        phone
    });
}

module.exports = {

    PASSWORD_MIN_LENGTH,

    PASSWORD_MAX_BYTES,

    normalizeEmail,

    isValidEmail,

    normalizePhone,

    isValidPassword,

    validateCustomerAuthInput
};

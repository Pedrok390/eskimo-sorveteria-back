"use strict";

const MAX_ADDRESSES = 20;

const PROFILE_FIELDS = Object.freeze([
    "name",
    "phone"
]);

const ADDRESS_FIELDS = Object.freeze([
    "label",
    "street",
    "number",
    "complement",
    "neighborhood",
    "city",
    "state",
    "zipCode",
    "reference"
]);

const ADDRESS_LIMITS = Object.freeze({
    label: 40,
    street: 160,
    number: 20,
    complement: 120,
    neighborhood: 100,
    city: 100,
    state: 2,
    zipCode: 9,
    reference: 250
});

const STATES = new Set([
    "AC", "AL", "AP", "AM", "BA", "CE",
    "DF", "ES", "GO", "MA", "MT", "MS",
    "MG", "PA", "PB", "PR", "PE", "PI",
    "RJ", "RN", "RS", "RO", "RR", "SC",
    "SP", "SE", "TO"
]);

const REQUIRED_ADDRESS_FIELDS = [
    "street",
    "number",
    "neighborhood",
    "city",
    "state",
    "zipCode"
];

function invalid(message, code = "CUSTOMER_DATA_INVALID") {

    return {
        valid: false,
        message,
        code
    };
}

function valid(data) {

    return {
        valid: true,
        data
    };
}

function isObject(value) {

    if (
        value === null ||
        typeof value !== "object" ||
        Array.isArray(value)
    ) {

        return false;
    }

    const prototype = Object.getPrototypeOf(value);

    return (
        prototype === Object.prototype ||
        prototype === null
    );
}

function validateFields(body, allowed) {

    if (!isObject(body)) {

        return invalid("Dados informados inválidos.");
    }

    if (
        Object.keys(body).some(
            key => !allowed.includes(key)
        )
    ) {

        return invalid(
            "A solicitação contém campos não autorizados.",
            "CUSTOMER_FIELD_NOT_ALLOWED"
        );
    }

    return null;
}

function hasControlCharacters(value) {

    return /[\u0000-\u001f\u007f]/.test(value);
}

function normalizePhone(value) {

    if (
        typeof value !== "string" ||
        value.length > 40 ||
        !/^[0-9+(). -]+$/.test(value)
    ) {

        return null;
    }

    let phone = value.replace(/\D/g, "");

    if (
        phone.length === 13 &&
        phone.startsWith("55")
    ) {

        phone = phone.slice(2);
    }

    if (!/^[1-9]{2}\d{9}$/.test(phone)) {

        return null;
    }

    return phone;
}

function validateProfile(body) {

    const fieldError = validateFields(
        body,
        PROFILE_FIELDS
    );

    if (fieldError) {

        return fieldError;
    }

    if (typeof body.name !== "string") {

        return invalid("Informe seu nome completo.");
    }

    const name = body.name.trim();

    if (
        name.length < 3 ||
        name.length > 120 ||
        hasControlCharacters(name)
    ) {

        return invalid(
            "O nome deve possuir entre 3 e 120 caracteres."
        );
    }

    const phone = normalizePhone(body.phone);

    if (!phone) {

        return invalid(
            "Informe um celular válido com DDD."
        );
    }

    return valid({
        name,
        phone
    });
}

function validateAddress(body) {

    const fieldError = validateFields(
        body,
        ADDRESS_FIELDS
    );

    if (fieldError) {

        return fieldError;
    }

    const data = {};

    for (const field of ADDRESS_FIELDS) {

        const value = body[field] ?? "";

        if (typeof value !== "string") {

            return invalid(
                "Campo de endereço inválido: " + field
            );
        }

        const normalized = value.trim();

        if (
            normalized.length > ADDRESS_LIMITS[field] ||
            hasControlCharacters(normalized)
        ) {

            return invalid(
                "Campo de endereço inválido ou muito longo: " + field
            );
        }

        data[field] = normalized;
    }

    data.label = data.label || "Casa";

    if (
        REQUIRED_ADDRESS_FIELDS.some(
            field => !data[field]
        )
    ) {

        return invalid(
            "Preencha todos os campos obrigatórios."
        );
    }

    data.state = data.state.toUpperCase();

    if (!STATES.has(data.state)) {

        return invalid("Estado inválido.");
    }

    if (!/^\d{5}-?\d{3}$/.test(data.zipCode)) {

        return invalid("CEP inválido.");
    }

    data.zipCode = data.zipCode.replace(/\D/g, "");

    return valid(data);
}

function isAddressId(value) {

    return (
        typeof value === "string" &&
        /^[a-fA-F0-9]{24}$/.test(value)
    );
}

module.exports = {
    MAX_ADDRESSES,
    PROFILE_FIELDS,
    ADDRESS_FIELDS,
    normalizePhone,
    validateProfile,
    validateAddress,
    isAddressId
};

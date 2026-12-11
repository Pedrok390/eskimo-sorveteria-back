const { createHash } = require("node:crypto");

const { MAX_ITEMS, MAX_CRATES } = require("../factoryOrderCalculator");

function fail(message, statusCode = 400) {
    throw Object.assign(
        new Error(message),
        { statusCode }
    );
}

function validId(value) {
    return (
        typeof value === "string" &&
        /^[a-f0-9]{24}$/i.test(value)
    );
}

function validateBody(body, allowedFields) {

    if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body)
    ) {
        fail("Dados do pedido inválidos.");
    }

    if (
        Object.keys(body).some(key =>
            !allowedFields.includes(key)
        )
    ) {
        fail("Existem campos não permitidos.");
    }
}

function validRevision(value) {

    if (
        !Number.isSafeInteger(value) ||
        value < 1
    ) {
        fail("Revisão do pedido inválida.");
    }

    return value;
}

function normalizeInput(body, extraFields = []) {

    validateBody(body, [
        "templateId",
        "items",
        "notes",
        ...extraFields
    ]);

    if (!validId(body.templateId)) {
        fail("Modelo da fábrica inválido.");
    }

    if (
        !Array.isArray(body.items) ||
        body.items.length < 1 ||
        body.items.length > MAX_ITEMS
    ) {
        fail("Informe os produtos do pedido.");
    }

    const seen = new Set();

    const items = body.items.map(item => {

        validateBody(item, [
            "factoryCode",
            "crates"
        ]);

        if (
            typeof item.factoryCode !== "string" ||
            !/^\d{1,20}$/.test(item.factoryCode) ||
            seen.has(item.factoryCode) ||
            !Number.isSafeInteger(item.crates) ||
            item.crates < 1 ||
            item.crates > MAX_CRATES
        ) {
            fail(
                "Código ou quantidade de engradados inválida."
            );
        }

        seen.add(item.factoryCode);

        return {
            factoryCode: item.factoryCode,
            crates: item.crates
        };
    });

    items.sort((a, b) =>
        a.factoryCode.localeCompare(b.factoryCode)
    );

    const notes =
        body.notes === undefined
            ? ""
            : body.notes;

    if (
        typeof notes !== "string" ||
        notes.length > 2000
    ) {
        fail("Observações inválidas.");
    }

    return {
        templateId: body.templateId.toLowerCase(),
        items,
        notes: notes.trim()
    };
}

function creationHash(input) {

    return createHash("sha256")
        .update(JSON.stringify(input))
        .digest("hex");
}

function normalizeDescription(value) {

    return String(value || "")
        .replace(/^\s*\(ESGOTADO\)\s*/i, "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

module.exports = {
    fail,
    validId,
    validateBody,
    validRevision,
    normalizeInput,
    creationHash,
    normalizeDescription
};


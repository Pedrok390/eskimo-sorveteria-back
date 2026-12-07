
// =====================================
// NORMALIZAR CNPJ
// =====================================

function normalizeCnpj(value) {
    if (typeof value !== "string") {
        return "";
    }

    return value
        .trim()
        .toUpperCase()
        .replace(/[.\-\/\s]/g, "");
}

// =====================================
// CALCULAR DÍGITO VERIFICADOR
// =====================================

function calculateDigit(value, weights) {
    const total = [...value].reduce(
        (sum, character, index) => {

            const numericValue =
                character.charCodeAt(0) - 48;

            return sum +
                numericValue * weights[index];
        },

        0
    );

    const remainder = total % 11;

    return remainder < 2
        ? 0
        : 11 - remainder;
}

// =====================================
// VALIDAR CNPJ
// =====================================

function isValidCnpj(value) {
    const cnpj = normalizeCnpj(value);

    // As 12 primeiras posições podem
    // conter letras e números.
    //
    // As duas últimas permanecem numéricas.

    if (!/^[A-Z0-9]{12}[0-9]{2}$/.test(cnpj)) {
        return false;
    }

    // Rejeitar sequências repetidas.

    if (/^([0-9])\1{13}$/.test(cnpj)) {
        return false;
    }

    const base = cnpj.slice(0, 12);

    const firstDigit = calculateDigit(
        base,

        [
            5, 4, 3, 2,
            9, 8, 7, 6,
            5, 4, 3, 2
        ]
    );

    const secondDigit = calculateDigit(
        base + firstDigit,

        [
            6, 5, 4, 3, 2,
            9, 8, 7, 6,
            5, 4, 3, 2
        ]
    );

    return (
        cnpj.slice(12) ===
        `${firstDigit}${secondDigit}`
    );
}

module.exports = {
    normalizeCnpj,
    isValidCnpj
};

// =====================================
// NORMALIZAR CPF
// =====================================

function normalizeCpf(value) {
    if (typeof value !== "string") {
        return "";
    }

    const cpf = value.trim();

    if (!/^(\d{11}|\d{3}\.\d{3}\.\d{3}-\d{2})$/.test(cpf)) {
        return "";
    }

    return cpf.replace(/[.-]/g, "");
}

// =====================================
// CALCULAR DÍGITO VERIFICADOR
// =====================================

function calculateDigit(base) {
    let total = 0;

    for (let index = 0; index < base.length; index++) {
        total += Number(base[index]) *
            (base.length + 1 - index);
    }

    const remainder = total % 11;

    return remainder < 2
        ? 0
        : 11 - remainder;
}

// =====================================
// VALIDAR CPF
// =====================================

function isValidCpf(value) {
    const cpf = normalizeCpf(value);

    if (!/^\d{11}$/.test(cpf)) {
        return false;
    }

    // Rejeitar números repetidos.

    if (/^(\d)\1{10}$/.test(cpf)) {
        return false;
    }

    const base = cpf.slice(0, 9);

    const firstDigit = calculateDigit(base);

    const secondDigit = calculateDigit(
        base + firstDigit
    );

    return (
        cpf.slice(9) ===
        `${firstDigit}${secondDigit}`
    );
}

// =====================================
// EXPORTAR FUNÇÕES
// =====================================

module.exports = {
    normalizeCpf,
    isValidCpf
};
function normalizeCpf(value) {
    return String(value || "").replace(/\D/g, "");
}

function isValidCpf(value) {
    const cpf = normalizeCpf(value);

    if (cpf.length !== 11) {
        return false;
    }

    // Impedir CPFs com todos os dígitos iguais
    if (/^(\d)\1{10}$/.test(cpf)) {
        return false;
    }

    function calculateDigit(length) {
        let sum = 0;

        for (let i = 0; i < length; i++) {
            sum += Number(cpf[i]) * (length + 1 - i);
        }

        const remainder = (sum * 10) % 11;

        return remainder === 10 ? 0 : remainder;
    }

    return (
        calculateDigit(9) === Number(cpf[9]) &&
        calculateDigit(10) === Number(cpf[10])
    );
}

module.exports = {
    normalizeCpf,
    isValidCpf
};
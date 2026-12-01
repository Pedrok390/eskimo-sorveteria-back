
function toCents(amount) {

    if (
        typeof amount !== "number" ||
        !Number.isFinite(amount) ||
        amount < 0
    ) {
        throw new Error("Valor monetário inválido");
    }

    const scaled = amount * 100;

    const cents = Math.round(scaled);

    if (
        !Number.isSafeInteger(cents) ||
        Math.abs(scaled - cents) > 0.000001
    ) {
        throw new Error(
            "Precisão monetária inválida"
        );
    }

    return cents;
}

function fromCents(amountInCents) {

    if (
        !Number.isSafeInteger(amountInCents) ||
        amountInCents < 0
    ) {
        throw new Error(
            "Valor em centavos inválido"
        );
    }

    return amountInCents / 100;
}

module.exports = {

    toCents,

    fromCents

};


function calculateTerminalFee({

    terminal,

    method,

    installments = null,

    amountInCents

}) {

    if (
        !Number.isSafeInteger(amountInCents) ||
        amountInCents <= 0
    ) {
        throw new Error(
            "Valor do pagamento inválido"
        );
    }

    const unknownFee = {

        percentage: null,

        estimatedFeeInCents: null,

        estimatedNetAmountInCents: null
    };

    if (!terminal?.feeSettings?.enabled) {

        return unknownFee;
    }

    const rules =
        terminal.feeSettings.rules || [];

    if (
        method === "credit" &&
        (
            !Number.isSafeInteger(installments) ||
            installments < 1
        )
    ) {
        return unknownFee;
    }

    const rule = rules.find((item) => {

        if (item.method !== method) {
            return false;
        }

        if (method === "credit") {

            return item.installments === installments;
        }

        return item.installments == null;
    });

    if (!rule) {

        return unknownFee;
    }

    const percentage = rule.percentage;

    if (
        typeof percentage !== "number" ||
        !Number.isFinite(percentage) ||
        percentage < 0 ||
        percentage > 100 ||
        Math.abs(
            percentage * 100 -
            Math.round(percentage * 100)
        ) >= 0.000001
    ) {
        throw new Error(
            "Percentual de taxa inválido"
        );
    }

    // Converter percentual em pontos-base.
    // Exemplo: 3,19% = 319 pontos-base.

    const basisPoints = Math.round(
        percentage * 100
    );

    // Calcular com números inteiros e
    // arredondar para o centavo mais próximo.

    const estimatedFeeInCents = Number(

        (
            BigInt(amountInCents) *
            BigInt(basisPoints) +
            5000n
        ) / 10000n
    );

    const estimatedNetAmountInCents =

        amountInCents -

        estimatedFeeInCents;

    return {

        percentage,

        estimatedFeeInCents,

        estimatedNetAmountInCents
    };
}

module.exports = {

    calculateTerminalFee

};

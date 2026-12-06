
const BANKNOTES = [
    20000,
    10000,
    5000,
    2000,
    1000,
    500,
    200
];

const COINS = [
    100,
    50,
    25,
    10,
    5,
    1
];

const DENOMINATIONS = [
    ...BANKNOTES,
    ...COINS
];

// =====================================
// CALCULAR CONTAGEM
// =====================================

function calculateCashCount(denominations) {

    if (!Array.isArray(denominations)) {

        throw new Error(
            "Informe as denominações do caixa"
        );
    }

    if (
        denominations.length !==
        DENOMINATIONS.length
    ) {

        throw new Error(
            "Informe todas as denominações de notas e moedas"
        );
    }

    const values = new Set();

    let total = 0;

    for (const item of denominations) {

        if (
            !item ||
            typeof item !== "object"
        ) {

            throw new Error(
                "Denominação inválida"
            );
        }

        const {
            value,
            quantity
        } = item;

        if (!DENOMINATIONS.includes(value)) {

            throw new Error(
                "Denominação inválida"
            );
        }

        if (values.has(value)) {

            throw new Error(
                "Denominação duplicada"
            );
        }

        if (
            !Number.isSafeInteger(quantity) ||
            quantity < 0 ||
            quantity > 100000
        ) {

            throw new Error(
                "Quantidade de notas ou moedas inválida"
            );
        }

        values.add(value);

        total += value * quantity;
    }

    if (!Number.isSafeInteger(total)) {

        throw new Error(
            "Valor total do caixa inválido"
        );
    }

    return total;
}

// =====================================
// EXPORTAR
// =====================================

module.exports = calculateCashCount;

module.exports.BANKNOTES =
    Object.freeze(BANKNOTES);

module.exports.COINS =
    Object.freeze(COINS);

module.exports.DENOMINATIONS =
    Object.freeze(DENOMINATIONS);


const CashRegisterSettings = require(
    "../../models/cash/cashRegisterSettings"
);

// =====================================
// DENOMINAÇÕES SUPORTADAS
// Valores em centavos
// =====================================

const BANKNOTES = [
    5000,
    2000,
    1000,
    500,
    200
];

// =====================================
// SERIALIZAR CONFIGURAÇÕES
// =====================================

function serializeSettings(settings, cashRegister) {

    const quantities = new Map(
        (settings.defaultBanknotes || []).map(
            item => [
                Math.round(item.value * 100),
                item.quantity
            ]
        )
    );

    return {

        cashRegisterId:
            String(cashRegister._id),

        cashRegisterName:
            cashRegister.name,

        storeId:
            String(cashRegister.store),

        configured:
            !settings.isNew,

        defaultBanknotes:
            BANKNOTES.map(value => ({

                value,

                quantity:
                    quantities.get(value) ?? 0

            })),

        coinOpeningMode:
            settings.coinOpeningMode,

        allowOpeningAdjustments:
            settings.allowOpeningAdjustments,

        updatedAt:
            settings.updatedAt || null

    };
}

// =====================================
// VALIDAR NOTAS PADRÃO
// =====================================

function validateBanknotes(banknotes) {

    if (
        !Array.isArray(banknotes) ||
        banknotes.length !== BANKNOTES.length
    ) {

        throw new Error(
            "Informe todas as denominações de notas"
        );
    }

    const values = new Set();

    let total = 0;

    for (const item of banknotes) {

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

        if (!BANKNOTES.includes(value)) {

            throw new Error(
                "Denominação de nota inválida"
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
                "Quantidade de notas inválida"
            );
        }

        values.add(value);

        total += value * quantity;
    }

    if (!Number.isSafeInteger(total)) {

        throw new Error(
            "Valor total inválido"
        );
    }

    // O model existente armazena as
    // denominações padrão em reais.

    return BANKNOTES.map(value => ({

        value:
            value / 100,

        quantity:
            banknotes.find(
                item => item.value === value
            ).quantity

    }));
}

// =====================================
// CONSULTAR CONFIGURAÇÕES
// =====================================

async function getCashRegisterSettings(
    req,
    res,
    next
) {

    try {

        const cashRegister =
            req.cashRegister;

        let settings =
            await CashRegisterSettings.findOne({

                cashRegister:
                    cashRegister._id

            });

        // Se ainda não existir configuração,
        // retornar os valores padrão.

        if (!settings) {

            settings = new CashRegisterSettings({

                cashRegister:
                    cashRegister._id

            });
        }

        res.set(
            "Cache-Control",
            "no-store"
        );

        return res.status(200).json({

            settings:
                serializeSettings(
                    settings,
                    cashRegister
                )

        });

    } catch (error) {

        return next(error);
    }
}

// =====================================
// ATUALIZAR CONFIGURAÇÕES
// =====================================

async function updateCashRegisterSettings(
    req,
    res,
    next
) {

    try {

        const cashRegister =
            req.cashRegister;

        const {
            defaultBanknotes
        } = req.body || {};

        let banknotes;

        try {

            banknotes =
                validateBanknotes(
                    defaultBanknotes
                );

        } catch (error) {

            return res.status(400).json({

                message:
                    error.message

            });
        }

        const settings =
            await CashRegisterSettings.findOneAndUpdate(

                {
                    cashRegister:
                        cashRegister._id
                },

                {
                    $set: {

                        defaultBanknotes:
                            banknotes,

                        coinOpeningMode:
                            "previous_closing",

                        allowOpeningAdjustments:
                            true

                    }
                },

                {
                    upsert: true,

                    returnDocument: "after",

                    runValidators: true,

                    setDefaultsOnInsert: true
                }

            );

        return res.status(200).json({

            message:
                "Configurações do caixa atualizadas",

            settings:
                serializeSettings(
                    settings,
                    cashRegister
                )

        });

    } catch (error) {

        if (error.code === 11000) {

            return res.status(409).json({

                message:
                    "Configurações alteradas por outra operação. " +
                    "Consulte novamente o terminal."

            });
        }

        return next(error);
    }
}

// =====================================
// EXPORTAR CONTROLLERS
// =====================================

module.exports = {

    getCashRegisterSettings,

    updateCashRegisterSettings

};

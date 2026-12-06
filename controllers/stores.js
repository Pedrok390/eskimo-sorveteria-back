
const mongoose = require("mongoose");

const Store = require("../models/stores");

const User = require("../models/users");

// =====================================
// LISTAR LOJAS AUTORIZADAS
// =====================================

module.exports.getStores = async (
    req,
    res,
    next
) => {

    try {

        const user = await User.findById(
            req.user?._id
        ).select(
            "role store active"
        );

        if (!user || !user.active) {

            return res.status(403).send({
                message:
                    "Usuário sem acesso ao sistema"
            });

        }

        let filter;

        if (user.role === "owner") {

            filter = {
                owners: user._id,
                active: true
            };

        } else if (user.role === "employee") {

            if (!user.store) {
                return res.send([]);
            }

            filter = {
                _id: user.store,
                active: true
            };

        } else {

            return res.status(403).send({
                message:
                    "Perfil de usuário inválido"
            });

        }

        const stores = await Store.find(
            filter
        ).select(
            "name code active address"
        ).sort({
            name: 1
        });

        res.set(
            "Cache-Control",
            "no-store"
        );

        return res.send(stores);

    } catch (error) {

        return next(error);
    }
};

// =====================================
// CONSULTAR LOJA
// =====================================

module.exports.getStoreById = (
    req,
    res
) => {

    return res.send(req.store);
};

// =====================================
// CADASTRAR LOJA
// =====================================

module.exports.createStore = async (
    req,
    res,
    next
) => {

    try {

        const user = await User.findById(
            req.user?._id
        );

        if (
            !user ||
            !user.active ||
            user.role !== "owner"
        ) {

            return res.status(403).send({
                message:
                    "Somente proprietários podem cadastrar lojas"
            });

        }

        const {
            name,
            code,
            address
        } = req.body || {};

        if (
            typeof name !== "string" ||
            !name.trim() ||
            typeof code !== "string" ||
            !code.trim()
        ) {

            return res.status(400).send({
                message:
                    "Nome e código da loja são obrigatórios"
            });

        }

        const store = await Store.create({

            name: name.trim(),

            code: code.trim().toUpperCase(),

            address,

            owners: [
                user._id
            ],

            active: true

        });

        return res.status(201).send(store);

    } catch (error) {

        if (error.code === 11000) {

            return res.status(409).send({
                message:
                    "Já existe uma loja com esse código"
            });

        }

        if (error.name === "ValidationError") {

            return res.status(400).send({
                message:
                    "Dados da loja inválidos"
            });

        }

        return next(error);
    }
};

// =====================================
// SERIALIZAR CONFIGURAÇÕES DE CAIXA
// =====================================

function serializeCashSettings(store) {

    return {

        storeId:
            String(store._id),

        storeName:
            store.name,

        operationMode:
            store.cashSettings?.operationMode ||
            "shared",

        closingMode:
            store.cashSettings?.closingMode ||
            "both"

    };
}

// =====================================
// CONSULTAR CONFIGURAÇÕES DE CAIXA
// =====================================

module.exports.getCashSettings = (
    req,
    res
) => {

    res.set(
        "Cache-Control",
        "no-store"
    );

    return res.send({

        settings:
            serializeCashSettings(
                req.store
            )

    });
};

// =====================================
// ATUALIZAR CONFIGURAÇÕES DE CAIXA
// =====================================

module.exports.updateCashSettings = async (
    req,
    res,
    next
) => {

    try {

        const {
            operationMode,
            closingMode
        } = req.body || {};

        const allowedOperationModes = [

            "shared",
            "individual",
            "mixed"

        ];

        const allowedClosingModes = [

            "individual",
            "group",
            "both"

        ];

        if (
            !allowedOperationModes.includes(
                operationMode
            )
        ) {

            return res.status(400).send({
                message:
                    "Modelo de operação inválido"
            });

        }

        if (
            !allowedClosingModes.includes(
                closingMode
            )
        ) {

            return res.status(400).send({
                message:
                    "Modelo de fechamento inválido"
            });

        }

        // Atualizar somente os campos
        // relacionados às configurações de caixa.

        const store = await Store.findOneAndUpdate(

            {
                _id: req.store._id,
                active: true,
                owners: req.currentUser._id
            },

            {
                $set: {
                    "cashSettings.operationMode":
                        operationMode,

                    "cashSettings.closingMode":
                        closingMode
                }
            },

            {
                returnDocument: "after",
                runValidators: true
            }

        );

        if (!store) {

            return res.status(403).send({
                message:
                    "Loja indisponível ou sem autorização"
            });

        }

        return res.send({

            message:
                "Configurações salvas com sucesso",

            settings:
                serializeCashSettings(store)

        });

    } catch (error) {

        return next(error);
    }
};

// =====================================
// ATUALIZAR CONFIGURAÇÕES ONLINE
// =====================================

module.exports.updateOnlineOrderSettings = async (
    req,
    res,
    next
) => {

    try {

        const {
            serviceFee
        } = req.body || {};

        const store = req.store;

        if (serviceFee !== undefined) {

            if (
                !serviceFee ||
                typeof serviceFee !== "object" ||
                Array.isArray(serviceFee)
            ) {

                return res.status(400).send({
                    message:
                        "Configuração de taxa inválida"
                });

            }

            const current =
                store.onlineOrderSettings?.serviceFee;

            const type =
                serviceFee.type ??
                current?.type ??
                "percentage";

            const rawValue =
                serviceFee.value ??
                current?.value ??
                0;

            if (
                !["percentage", "fixed"].includes(type) ||
                !["number", "string"].includes(
                    typeof rawValue
                ) ||
                String(rawValue).trim() === ""
            ) {

                return res.status(400).send({
                    message:
                        "Tipo ou valor da taxa inválido"
                });

            }

            const value = Number(rawValue);

            if (
                !Number.isFinite(value) ||
                value < 0 ||
                (type === "percentage" && value > 100)
            ) {

                return res.status(400).send({
                    message:
                        "Valor da taxa de serviço inválido"
                });

            }

            if (
                serviceFee.enabled !== undefined &&
                ![true, false, "true", "false"].includes(
                    serviceFee.enabled
                )
            ) {

                return res.status(400).send({
                    message:
                        "Situação da taxa de serviço inválida"
                });

            }

            store.onlineOrderSettings.serviceFee.type =
                type;

            store.onlineOrderSettings.serviceFee.value =
                value;

            if (serviceFee.enabled !== undefined) {

                store.onlineOrderSettings.serviceFee.enabled =
                    serviceFee.enabled === true ||
                    serviceFee.enabled === "true";

            }

        }

        await store.save();

        return res.send(store);

    } catch (error) {

        return next(error);
    }
};

// =====================================
// MÉTODOS DE PAGAMENTO PÚBLICOS
// =====================================

module.exports.getPublicPaymentMethods = async (
    req,
    res,
    next
) => {

    try {

        const {
            storeId
        } = req.params;

        if (
            !mongoose.isValidObjectId(storeId)
        ) {

            return res.status(400).send({
                message:
                    "ID da loja inválido"
            });

        }

        const store = await Store.findById(
            storeId
        ).select(
            "active onlineOrderSettings.paymentMethods"
        );

        if (!store || !store.active) {

            return res.status(404).send({
                message:
                    "Loja não encontrada ou inativa"
            });

        }

        const config =
            store.onlineOrderSettings?.paymentMethods;

        const methods = [];

        if (config?.pix?.enabled !== false) {

            methods.push("pix");

        }

        if (config?.credit?.enabled === true) {

            methods.push("credit");

        }

        if (config?.debit?.enabled === true) {

            methods.push("debit");

        }

        return res.send({

            storeId:
                String(store._id),

            methods

        });

    } catch (error) {

        return next(error);
    }
};

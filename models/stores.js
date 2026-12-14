
const mongoose = require("mongoose");

const {
    normalizeOnlineHours
} = require("../services/stores/onlineHours");

const storeSchema = new mongoose.Schema(
    {
        name: {
            type: String,
            required: true
        },

        code: {
            type: String,
            required: true,
            unique: true,
            trim: true,
            uppercase: true
        },

        owners: {
            type: [
                {
                    type: mongoose.Schema.Types.ObjectId,
                    ref: "User"
                }
            ],
            default: [],
            index: true
        },

        active: {
            type: Boolean,
            default: true
        },

        // =====================================
        // ENDEREÇO DA UNIDADE
        // =====================================

        address: {
            street: {
                type: String,
                default: ""
            },

            number: {
                type: String,
                default: ""
            },

            complement: {
                type: String,
                default: ""
            },

            neighborhood: {
                type: String,
                default: ""
            },

            city: {
                type: String,
                default: ""
            },

            state: {
                type: String,
                default: ""
            },

            zipCode: {
                type: String,
                default: ""
            }
        },

        // =====================================
        // CONFIGURAÇÕES DE CAIXA
        // =====================================

        cashSettings: {

            // Define o modelo preferencial
            // de operação da unidade.

            operationMode: {
                type: String,
                enum: [
                    "shared",
                    "individual",
                    "mixed"
                ],
                default: "shared"
            },

            // Define as modalidades de
            // fechamento permitidas na unidade.

            closingMode: {
                type: String,
                enum: [
                    "individual",
                    "group",
                    "both"
                ],
                default: "both"
            }

        },

        // =====================================
        // CONFIGURAÇÕES DE PEDIDOS ONLINE
        // =====================================

        onlineHours: {

            type: mongoose.Schema.Types.Mixed,

            default: null,

            validate: {

                validator(value) {

                    if (value === null) return true;

                    try {

                        normalizeOnlineHours(value);

                        return true;

                    } catch {

                        return false;
                    }
                },

                message: "Horario online invalido"
            }
        },

        onlineHoursRevision: {

            type: Number,

            default: 0,

            min: 0,

            validate: Number.isSafeInteger
        },

        deliverySettings: {

            provider: {

                type: String,

                enum: ["uber_direct", "ifood", "lalamove"],

                default: "uber_direct"
            },

            enabled: {

                type: Boolean,

                default: true
            },

            revision: {

                type: Number,

                default: 0,

                min: 0,

                validate: Number.isSafeInteger
            }
        },

        onlineOrderSettings: {
            serviceFee: {
                enabled: {
                    type: Boolean,
                    default: false
                },

                type: {
                    type: String,
                    enum: [
                        "percentage",
                        "fixed"
                    ],
                    default: "percentage"
                },

                value: {
                    type: Number,
                    default: 0,
                    min: 0
                }
            },

            paymentMethods: {
                pix: {
                    enabled: {
                        type: Boolean,
                        default: true
                    }
                },

                credit: {
                    enabled: {
                        type: Boolean,
                        default: false
                    }
                },

                debit: {
                    enabled: {
                        type: Boolean,
                        default: false
                    }
                }
            }
        }
    },

    {
        timestamps: true
    }
);

module.exports = mongoose.model(
    "Store",
    storeSchema
);

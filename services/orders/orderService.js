
const mongoose = require("mongoose");

const Checkout = require("../../models/checkouts");

const Order = require("../../models/orders");

const Store = require("../../models/stores");

const {
    reserveOrderStock
} = require("../stock/stockReservationService");

const {
    toCents
} = require("../../utils/money");

const {
    ORDER_PAYMENT_STATUS
} = require("../payments/paymentStatus");

// =====================================
// ERROS
// =====================================

function orderError(message, statusCode = 409) {

    return Object.assign(
        new Error(message),
        { statusCode }
    );
}

// =====================================
// MONTAR PEDIDO ONLINE
// =====================================

function buildOnlineOrderData(checkout) {

    const calculated =
        checkout.cartCalculation;

    if (
        !calculated ||

        !Array.isArray(calculated.items) ||

        calculated.items.length === 0 ||

        calculated.channel !== "online" ||

        String(calculated.store) !==
            String(checkout.store) ||

        checkout.currency !== "BRL" ||

        toCents(calculated.total) !==
            checkout.amountInCents ||

        toCents(calculated.deliveryFee) !==
            checkout.delivery.feeInCents
    ) {

        throw orderError(
            "Dados financeiros do checkout inconsistentes"
        );
    }

    // =====================================
    // PRODUTOS
    // =====================================

    const items = calculated.items.map(item => {

        if (
            !mongoose.isValidObjectId(item.product) ||

            !mongoose.isValidObjectId(item.storeProduct) ||

            !Number.isSafeInteger(item.quantity) ||

            item.quantity <= 0
        ) {

            throw orderError(
                "Produto do checkout inválido"
            );
        }

        const unitCostInCents =
            item.unitCostInCents ?? null;

        if (
            unitCostInCents !== null &&
            (
                !Number.isSafeInteger(unitCostInCents) ||
                unitCostInCents < 0 ||
                !Number.isSafeInteger(
                    unitCostInCents * item.quantity
                )
            )
        ) {
            throw orderError(
                "Custo historico do produto inconsistente"
            );
        }

        return {

            product: item.product,

            storeProduct: item.storeProduct,

            name: item.name,

            category: item.category,

            quantity: item.quantity,

            unitCostInCents,

            originalUnitPrice:
                item.originalUnitPrice,

            unitPrice:
                item.unitPrice,

            subtotal:
                item.subtotal,

            promotion:
                item.promotion || undefined

        };
    });

    const address =
        checkout.deliveryAddress || {};

    return {

        store: checkout.store,

        channel: "online",

        checkout: checkout._id,

        // =====================================
        // NOVO SISTEMA FINANCEIRO
        // =====================================

        paymentSchemaVersion: 2,

        paymentEnvironment: "test",

        paymentRevision: 0,

        paymentStatus:
            ORDER_PAYMENT_STATUS.UNPAID,

        paidAt: null,

        // =====================================
        // CLIENTE
        // =====================================

        client: checkout.client,

        customer: {

            identified: false,

            name:
                checkout.customerSnapshot.name,

            phone:
                checkout.customerSnapshot.phone,

            cpf: null,

            address: {

                street:
                    address.street,

                number:
                    address.number,

                complement:
                    address.complement,

                neighborhood:
                    address.neighborhood,

                city:
                    address.city,

                state:
                    address.state,

                zipCode:
                    address.zipCode,

                reference:
                    address.reference

            }
        },

        // =====================================
        // PRODUTOS E VALORES
        // =====================================

        items,

        originalSubtotal:
            calculated.originalSubtotal,

        promotionDiscount:
            calculated.promotionDiscount,

        subtotal:
            calculated.subtotal,

        adjustedSubtotal:
            calculated.adjustedSubtotal,

        // =====================================
        // AJUSTES DO PDV
        // =====================================

        manualDiscount: {

            type: "fixed",

            value: 0,

            amount: 0

        },

        manualSurcharge: {

            type: "fixed",

            value: 0,

            amount: 0

        },

        // =====================================
        // TAXA DE SERVIÇO
        // =====================================

        serviceFee:
            calculated.serviceFeeDetails,

        // =====================================
        // ENTREGA
        // =====================================

        fulfillmentMethod:
            checkout.fulfillmentMethod,

        deliveryFee:
            calculated.deliveryFee,

        delivery: {

            provider:
                checkout.delivery.provider,

            quoteId:
                checkout.delivery.quoteId,

            quoteExpiresAt:
                checkout.delivery.expiresAt,

            deliveryId: null,

            status: "quoted"

        },

        // =====================================
        // VALOR TOTAL
        // =====================================

        total: calculated.total,

        // ARRAY LEGADO NÃO UTILIZADO

        payments: [],

        employee: null,

        // STATUS OPERACIONAL

        status: "pending"

    };
}

// =====================================
// CRIAR PEDIDO A PARTIR DO CHECKOUT
// =====================================

async function createOrderFromCheckout({

    checkoutId,

    clientId,

    storeId

}) {

    // VALIDAR AMBIENTE

    if (
        process.env.PAYMENTS_V2_ENABLED !== "true" ||

        String(storeId) !==
            process.env.MP_TEST_STORE_ID
    ) {

        throw orderError(
            "Criação de pedidos V2 indisponível",
            503
        );
    }

    // VALIDAR IDENTIFICADORES

    if (
        ![
            checkoutId,
            clientId,
            storeId
        ].every(id => mongoose.isValidObjectId(id))
    ) {

        throw orderError(
            "Identificadores inválidos",
            400
        );
    }

    const session =
        await mongoose.startSession();

    let order;

    try {

        await session.withTransaction(async () => {

            // =====================================
            // BUSCAR CHECKOUT DO CLIENTE
            // =====================================

            const checkout =
                await Checkout.findOne({

                    _id: checkoutId,

                    client: clientId,

                    store: storeId,

                    channel: "online"

                }).session(session);

            if (!checkout) {

                throw orderError(
                    "Checkout não encontrado",
                    404
                );
            }

            // =====================================
            // IMPEDIR PEDIDOS DUPLICADOS
            // =====================================

            const existing =
                await Order.findOne({

                    checkout: checkout._id,

                    client: clientId,

                    store: storeId,

                    paymentSchemaVersion: 2,

                    paymentEnvironment: "test"

                }).session(session);

            if (existing) {

                order = existing;

                return;
            }

            // =====================================
            // VALIDAR CHECKOUT
            // =====================================

            if (
                checkout.status !== "open" ||

                checkout.fulfillmentMethod !== "delivery" ||

                !checkout.expiresAt ||

                checkout.expiresAt <= new Date() ||

                !checkout.delivery.expiresAt ||

                checkout.delivery.expiresAt <= new Date()
            ) {

                throw orderError(
                    "Checkout expirado ou indisponível"
                );
            }

            // =====================================
            // VALIDAR LOJA
            // =====================================

            const store =
                await Store.findOne({

                    _id: storeId,

                    active: true

                }).session(session);

            if (
                !store ||

                store.onlineOrderSettings
                    ?.paymentMethods
                    ?.pix
                    ?.enabled === false
            ) {

                throw orderError(
                    "Loja ou pagamento indisponível"
                );
            }

            // =====================================
            // RESERVAR O CHECKOUT
            // =====================================

            if (

                checkout.delivery?.provider === "lalamove" ||

                process.env.LALAMOVE_CHECKOUT_PAYMENT_ENABLED === "true"

            ) {

                const {

                    assertOnlineCheckoutAllowed

                } = require(
                    "../stores/onlineCheckoutAccess"
                );

                const {

                    assertLalamovePayableQuote

                } = require(
                    "../lalamove/lalamovePayableQuotePolicy"
                );

                assertOnlineCheckoutAllowed(

                    store,

                    new Date(),

                    {

                        customerId: checkout.client,

                        expectedProvider:
                            checkout.delivery?.provider
                    }
                );

                if (checkout.delivery?.provider === "lalamove") {

                    assertLalamovePayableQuote({

                        delivery: checkout.delivery,

                        expiresAt:
                            checkout.delivery.expiresAt
                    });
                }
            }

            const submittedCheckout =
                await Checkout.findOneAndUpdate(

                    {

                        _id: checkout._id,

                        status: "open",

                        expiresAt: {

                            $gt: new Date()

                        },

                        "delivery.expiresAt": {

                            $gt: new Date()

                        }
                    },

                    {

                        $set: {

                            status: "submitted"

                        }
                    },

                    {

                        new: true,

                        session

                    }
                );

            if (!submittedCheckout) {

                throw orderError(
                    "Checkout indisponível"
                );
            }

            // =====================================
            // CRIAR PEDIDO
            // =====================================

            const createdOrders =
                await Order.create(

                    [

                        buildOnlineOrderData(
                            submittedCheckout
                        )

                    ],

                    { session }
                );

            // =====================================
            // ATRIBUIR PEDIDO
            // =====================================

            order = createdOrders[0];

            // =====================================
            // RESERVAR ESTOQUE
            // =====================================

            await reserveOrderStock({

                order,

                session

            });

        });

        return order;

    } finally {

        await session.endSession();
    }
}

module.exports = {

    createOrderFromCheckout

};

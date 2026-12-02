
const StoreProduct = require(
    "../../models/storeProducts"
);

const StockMovement = require(
    "../../models/stockMovements"
);

const {
    availableStockExpression
} = require("../../utils/stock");

function stockError(message) {

    return Object.assign(
        new Error(message),
        { statusCode: 409 }
    );
}

function validateContext(order, session) {

    if (!session?.inTransaction()) {

        throw stockError(
            "Operação exige uma transação"
        );
    }

    if (
        !order ||
        order.paymentSchemaVersion !== 2 ||
        order.paymentEnvironment !== "test" ||
        order.channel !== "online" ||
        !order.items?.length
    ) {
        throw stockError(
            "Pedido inválido para reserva"
        );
    }

    const products = new Set();

    for (const item of order.items) {

        const id = String(item.storeProduct);

        if (
            !item.storeProduct ||
            !item.product ||
            !Number.isSafeInteger(item.quantity) ||
            item.quantity <= 0 ||
            products.has(id)
        ) {
            throw stockError(
                "Itens da reserva inconsistentes"
            );
        }

        products.add(id);
    }
}

function productFilter(order, item) {

    return {
        _id: item.storeProduct,
        store: order.store,
        product: item.product
    };
}

// =====================================
// RESERVAR ESTOQUE
// =====================================

async function reserveOrderStock({

    order,

    session

}) {

    validateContext(order, session);

    if (
        order.stockReservation.status === "reserved"
    ) {
        return order;
    }

    if (
        order.status !== "pending" ||
        order.paymentStatus !== "unpaid" ||
        order.stockReservation.status !== "none"
    ) {
        throw stockError(
            "Pedido indisponível para reserva"
        );
    }

    for (const item of order.items) {

        const updated =
            await StoreProduct.findOneAndUpdate(

                {
                    ...productFilter(order, item),

                    available: true,

                    availableOnline: true,

                    $expr: {

                        $gte: [
                            availableStockExpression(),
                            item.quantity
                        ]
                    }
                },

                {
                    $inc: {
                        reservedStock: item.quantity
                    }
                },

                {
                    new: true,
                    session
                }
            );

        if (!updated) {

            throw stockError(
                `Estoque insuficiente: ${item.name}`
            );
        }
    }

    order.stockReservation.status =
        "reserved";

    order.stockReservation.reservedAt =
        new Date();

    await order.save({ session });

    return order;
}

// =====================================
// CONSUMIR RESERVA
// =====================================

async function consumeOrderReservation({

    order,

    session

}) {

    validateContext(order, session);

    if (
        order.stockReservation.status === "consumed"
    ) {
        return order;
    }

    if (
        order.status !== "pending" ||
        order.stockReservation.status !== "reserved" ||
        order.paymentStatus !== "paid"
    ) {
        throw stockError(
            "Reserva indisponível para consumo"
        );
    }

    for (const item of order.items) {

        const before =
            await StoreProduct.findOneAndUpdate(

                {
                    ...productFilter(order, item),

                    reservedStock: {
                        $gte: item.quantity
                    },

                    $expr: {
                        $gte: [
                            "$stock",
                            "$reservedStock"
                        ]
                    }
                },

                {
                    $inc: {
                        stock: -item.quantity,

                        reservedStock: -item.quantity
                    }
                },

                {
                    new: false,
                    session
                }
            );

        if (!before) {

            throw stockError(
                `Reserva inconsistente: ${item.name}`
            );
        }

        // REGISTRAR A SAÍDA REAL DO ESTOQUE

        await StockMovement.create(

            [
                {
                    store: order.store,

                    storeProduct: item.storeProduct,

                    product: item.product,

                    type: "sale",

                    direction: "out",

                    quantity: item.quantity,

                    stockBefore: before.stock,

                    stockAfter:
                        before.stock - item.quantity,

                    reason:
                        `Pedido online ${order._id}`,

                    order: order._id,

                    employee: order.employee || null
                }
            ],

            { session }
        );
    }

    order.stockReservation.status =
        "consumed";

    order.stockReservation.consumedAt =
        new Date();

    await order.save({ session });

    return order;
}

// =====================================
// LIBERAR RESERVA
// =====================================

// Uso interno.
// O serviço de cancelamento deverá confirmar
// que não existe cobrança pendente ou aprovada.

async function releaseOrderReservation({

    order,

    session

}) {

    validateContext(order, session);

    if (
        order.stockReservation.status === "released"
    ) {
        return order;
    }

    if (
        order.stockReservation.status !== "reserved" ||
        order.status !== "cancelled" ||
        order.paymentStatus !== "unpaid"
    ) {
        throw stockError(
            "Reserva indisponível para liberação"
        );
    }

    for (const item of order.items) {

        const updated =
            await StoreProduct.findOneAndUpdate(

                {
                    ...productFilter(order, item),

                    reservedStock: {
                        $gte: item.quantity
                    }
                },

                {
                    $inc: {
                        reservedStock: -item.quantity
                    }
                },

                {
                    new: true,
                    session
                }
            );

        if (!updated) {

            throw stockError(
                `Reserva inconsistente: ${item.name}`
            );
        }
    }

    order.stockReservation.status =
        "released";

    order.stockReservation.releasedAt =
        new Date();

    await order.save({ session });

    return order;
}

module.exports = {

    reserveOrderStock,

    consumeOrderReservation,

    releaseOrderReservation

};

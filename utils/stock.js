
function getAvailableStock(storeProduct) {

    const stock =
        Number(storeProduct.stock ?? 0);

    const reservedStock =
        Number(storeProduct.reservedStock ?? 0);

    return Math.max(
        0,
        stock - reservedStock
    );
}

// EXPRESSÃO PARA CONSULTAS MONGODB

function availableStockExpression() {

    return {
        $subtract: [
            "$stock",
            {
                $ifNull: [
                    "$reservedStock",
                    0
                ]
            }
        ]
    };
}

module.exports = {

    getAvailableStock,

    availableStockExpression

};


const StoreProduct = require("../models/storeProducts");
const Promotion = require("../models/promotions");
const Store = require("../models/stores");
const StoreCategory = require("../models/storeCategories");

const {
    getAvailableStock
} = require("./stock");

// =====================================
// ARREDONDAMENTO MONETÁRIO
// =====================================

function roundMoney(value) {
    return Number(Number(value).toFixed(2));
}

// =====================================
// CUSTO HISTÓRICO DO PRODUTO
// =====================================

// Converter o custo cadastrado em reais
// para centavos inteiros.
//
// Por compatibilidade com os produtos
// existentes:
//
// null = custo desconhecido.
// 0    = custo ainda não cadastrado.
//
// Não considerar produtos sem custo
// cadastrado como produtos gratuitos.

function getUnitCostInCents(record) {
    const cost = record.costPrice;

    if (
        typeof cost !== "number" ||
        !Number.isFinite(cost) ||
        cost <= 0
    ) {
        return null;
    }

    const cents = Math.round(cost * 100);

    if (
        !Number.isSafeInteger(cents) ||
        cents <= 0 ||
        Math.abs(cost * 100 - cents) > 0.000001
    ) {
        return null;
    }

    return cents;
}

// =====================================
// PROMOÇÕES DE CAMPANHA
// =====================================

function calculatePromotionPrice(
    originalPrice,
    promotion
) {
    if (promotion.discountType === "fixed_price") {
        if (promotion.promotionalPrice == null) {
            return originalPrice;
        }

        const price = Number(
            promotion.promotionalPrice
        );

        if (!Number.isFinite(price) || price < 0) {
            return originalPrice;
        }

        return roundMoney(price);
    }

    if (promotion.discountType === "percentage") {
        const percentage = Number(
            promotion.percentage
        );

        if (
            promotion.percentage == null ||
            !Number.isFinite(percentage) ||
            percentage < 0 ||
            percentage > 100
        ) {
            return originalPrice;
        }

        return roundMoney(
            originalPrice * (1 - percentage / 100)
        );
    }

    return originalPrice;
}

// =====================================
// VALIDAR PROMOÇÃO PADRÃO OU PERSONALIZADA
// =====================================

function validDefaultPromotion(promotion) {
    if (!promotion) return false;

    const price = promotion.promotionalPrice;
    const quantity = promotion.minimumQuantity;

    return (
        typeof price === "number" &&
        Number.isFinite(price) &&
        price > 0 &&
        Number.isSafeInteger(
            Math.round(price * 100)
        ) &&
        Math.abs(
            price * 100 - Math.round(price * 100)
        ) <= 0.000001 &&
        Number.isSafeInteger(quantity) &&
        quantity > 0
    );
}

// =====================================
// CARREGAR PROMOÇÕES PADRÃO DAS CATEGORIAS
// =====================================

async function getCategoryPromotions(
    storeId,
    categoryNames
) {
    if (categoryNames.size === 0) {
        return new Map();
    }

    const records = await StoreCategory.find({
        store: storeId
    })
        .select("category promotion")
        .populate("category", "name")
        .lean();

    const result = new Map();

    for (const record of records) {
        const name = record.category?.name;

        if (
            categoryNames.has(name) &&
            validDefaultPromotion(record.promotion)
        ) {
            result.set(name, record.promotion);
        }
    }

    return result;
}

// =====================================
// DESCONTO / ACRÉSCIMO MANUAL
// =====================================

function calculateAdjustment(
    subtotal,
    adjustment,
    adjustmentName
) {
    if (!adjustment) return 0;

    const {
        type,
        value
    } = adjustment;

    const numericValue = Number(value);

    if (
        !Number.isFinite(numericValue) ||
        numericValue < 0
    ) {
        throw new Error(
            `${adjustmentName} inválido`
        );
    }

    if (!["fixed", "percentage"].includes(type)) {
        throw new Error(
            `Tipo de ${adjustmentName} inválido`
        );
    }

    if (type === "percentage") {
        if (numericValue > 100) {
            throw new Error(
                `Percentual de ${adjustmentName} inválido`
            );
        }

        return roundMoney(
            subtotal * (numericValue / 100)
        );
    }

    return roundMoney(numericValue);
}

// =====================================
// CALCULAR CARRINHO — IMPLEMENTAÇÃO INTERNA
// =====================================

// includeCostSnapshot é controlado
// exclusivamente pelas funções internas
// deste módulo.
//
// Não receber essa configuração através
// do corpo de uma requisição pública.

async function calculateCartInternal(
    {
        storeId,
        items,
        channel,
        discount = null,
        surcharge = null,
        deliveryFee = 0
    },
    includeCostSnapshot = false
) {

    // =====================================
    // VALIDAÇÕES
    // =====================================

    if (!storeId) {
        throw new Error("Loja é obrigatória");
    }

    if (
        !Array.isArray(items) ||
        items.length === 0
    ) {
        throw new Error("Carrinho vazio");
    }

    if (!["store", "online"].includes(channel)) {
        throw new Error("Canal de venda inválido");
    }

    const store = await Store.findById(storeId);

    if (!store || !store.active) {
        throw new Error(
            "Loja não encontrada ou inativa"
        );
    }

    if (
        channel === "online" &&
        (discount || surcharge)
    ) {
        throw new Error(
            "Pedidos online não permitem desconto " +
            "ou acréscimo manual"
        );
    }

    // =====================================
    // AGRUPAR PRODUTOS REPETIDOS
    // =====================================

    const groupedItems = new Map();

    for (const item of items) {
        const quantity = Number(item?.quantity);

        if (
            !item?.productId ||
            !Number.isSafeInteger(quantity) ||
            quantity <= 0
        ) {
            throw new Error(
                "Item do carrinho inválido"
            );
        }

        const productId = String(item.productId);

        const totalQuantity =
            (groupedItems.get(productId) || 0) +
            quantity;

        if (!Number.isSafeInteger(totalQuantity)) {
            throw new Error("Quantidade inválida");
        }

        groupedItems.set(
            productId,
            totalQuantity
        );
    }

    const finalItems = [
        ...groupedItems.entries()
    ].map(([productId, quantity]) => ({
        productId,
        quantity
    }));

    const productIds = finalItems.map(
        item => item.productId
    );

    // =====================================
    // PRODUTOS DA UNIDADE
    // =====================================

    const storeProducts = await StoreProduct.find({
        store: storeId,

        product: {
            $in: productIds
        }
    }).populate("product");

    if (storeProducts.length !== productIds.length) {
        throw new Error(
            "Um ou mais produtos não pertencem a esta loja"
        );
    }

    const records = new Map(
        storeProducts
            .filter(record => record.product)
            .map(record => [
                String(record.product._id),
                record
            ])
    );

    // =====================================
    // MONTAR ITENS DO CARRINHO
    // =====================================

    const calculatedItems = finalItems.map(item => {
        const record = records.get(
            item.productId
        );

        if (!record) {
            throw new Error(
                "Produto não encontrado"
            );
        }

        const product = record.product;

        if (!record.available) {
            throw new Error(
                `${product.name} não está disponível`
            );
        }

        if (
            channel === "online" &&
            !record.availableOnline
        ) {
            throw new Error(
                `${product.name} não está disponível no site`
            );
        }

        const availableStock =
            getAvailableStock(record);

        if (availableStock < item.quantity) {
            throw new Error(
                `Estoque insuficiente para ${product.name}. ` +
                `Disponível: ${availableStock}`
            );
        }

        const price = Number(record.price);

        if (!Number.isFinite(price) || price < 0) {
            throw new Error(
                `Preço inválido para ${product.name}`
            );
        }

        const calculatedItem = {
            product: product._id,
            storeProduct: record._id,
            name: product.name,
            category: product.category,
            quantity: item.quantity,
            originalUnitPrice: price,
            unitPrice: price,
            promotion: null,
            subtotal: 0
        };

        // =====================================
        // SNAPSHOT DO CUSTO
        // =====================================

        // Incluir o custo somente quando o
        // cálculo for destinado à criação
        // interna de um pedido.
        //
        // O custo vem do StoreProduct
        // localizado pelo backend, nunca
        // dos valores enviados pelo cliente.

        if (includeCostSnapshot) {
            calculatedItem.unitCostInCents =
                getUnitCostInCents(record);
        }

        return calculatedItem;
    });

    // =====================================
    // QUANTIDADES POR CATEGORIA
    // =====================================

    const categoryQuantities = new Map();
    const inheritedQuantities = new Map();

    for (const item of calculatedItems) {
        const category = item.category;

        categoryQuantities.set(
            category,

            (categoryQuantities.get(category) || 0) +
            item.quantity
        );

        const record = records.get(
            String(item.product)
        );

        // Somente participantes da promoção padrão
        // contam para o mínimo da categoria.

        if (record.promotionMode === "category") {
            inheritedQuantities.set(
                category,

                (inheritedQuantities.get(category) || 0) +
                item.quantity
            );
        }
    }

    // =====================================
    // PROMOÇÕES HERDADAS
    // =====================================

    const categoryPromotions =
        await getCategoryPromotions(
            storeId,
            new Set(inheritedQuantities.keys())
        );

    // =====================================
    // PROMOÇÕES DE CAMPANHA EXISTENTES
    // =====================================

    const now = new Date();

    const promotions = await Promotion.find({
        store: storeId,
        active: true,

        [`channels.${channel}`]: true,

        $and: [
            {
                $or: [
                    { startsAt: null },
                    { startsAt: { $lte: now } }
                ]
            },

            {
                $or: [
                    { endsAt: null },
                    { endsAt: { $gte: now } }
                ]
            }
        ]
    });

    // =====================================
    // ESCOLHER O MELHOR PREÇO
    // =====================================

    for (const item of calculatedItems) {
        const record = records.get(
            String(item.product)
        );

        let bestPrice = item.originalUnitPrice;
        let bestPromotion = null;

        function considerPromotion(price, promotion) {
            if (
                Number.isFinite(price) &&
                price >= 0 &&
                price < bestPrice
            ) {
                bestPrice = price;
                bestPromotion = promotion;
            }
        }

        // =================================
        // PROMOÇÃO PADRÃO DA CATEGORIA
        // =================================

        if (record.promotionMode === "category") {
            const config = categoryPromotions.get(
                item.category
            );

            const quantity =
                inheritedQuantities.get(item.category) || 0;

            if (
                validDefaultPromotion(config) &&
                quantity >= config.minimumQuantity
            ) {
                considerPromotion(
                    config.promotionalPrice,
                    {
                        _id: null,

                        name:
                            `Promoção da categoria: ${item.category}`,

                        discountType: "fixed_price",

                        promotionalPrice:
                            config.promotionalPrice,

                        percentage: null
                    }
                );
            }
        }

        // =================================
        // PROMOÇÃO PERSONALIZADA
        // =================================

        if (record.promotionMode === "custom") {
            const config = record.customPromotion;

            if (
                validDefaultPromotion(config) &&
                item.quantity >= config.minimumQuantity
            ) {
                considerPromotion(
                    config.promotionalPrice,
                    {
                        _id: null,

                        name:
                            `Promoção individual: ${item.name}`,

                        discountType: "fixed_price",

                        promotionalPrice:
                            config.promotionalPrice,

                        percentage: null
                    }
                );
            }
        }

        // =================================
        // PROMOÇÕES DE CAMPANHA
        // =================================

        for (const promotion of promotions) {
            const matchesProduct =
                promotion.scope === "product" &&

                String(promotion.product) ===
                    String(item.product) &&

                item.quantity >= promotion.minimumQuantity;

            const matchesCategory =
                promotion.scope === "category" &&

                promotion.category === item.category &&

                (
                    categoryQuantities.get(item.category) || 0
                ) >= promotion.minimumQuantity;

            if (!matchesProduct && !matchesCategory) {
                continue;
            }

            const price = calculatePromotionPrice(
                item.originalUnitPrice,
                promotion
            );

            considerPromotion(
                price,
                promotion
            );
        }

        // =================================
        // SNAPSHOT DO PREÇO E DA PROMOÇÃO
        // =================================

        item.unitPrice = roundMoney(bestPrice);

        if (bestPromotion) {
            item.promotion = {
                promotionId:
                    bestPromotion._id || null,

                name:
                    bestPromotion.name,

                discountType:
                    bestPromotion.discountType,

                promotionalPrice:
                    bestPromotion.promotionalPrice ?? null,

                percentage:
                    bestPromotion.percentage ?? null
            };
        }

        item.subtotal = roundMoney(
            item.unitPrice * item.quantity
        );
    }

    // =====================================
    // SUBTOTAIS
    // =====================================

    const originalSubtotal = roundMoney(
        calculatedItems.reduce(
            (total, item) =>
                total +
                item.originalUnitPrice * item.quantity,
            0
        )
    );

    const subtotal = roundMoney(
        calculatedItems.reduce(
            (total, item) =>
                total + item.subtotal,
            0
        )
    );

    const promotionDiscount = roundMoney(
        originalSubtotal - subtotal
    );

    // =====================================
    // AJUSTES MANUAIS DO PDV
    // =====================================

    let manualDiscount = 0;
    let manualSurcharge = 0;

    if (channel === "store") {
        manualDiscount = calculateAdjustment(
            subtotal,
            discount,
            "desconto"
        );

        manualSurcharge = calculateAdjustment(
            subtotal,
            surcharge,
            "acréscimo"
        );
    }

    manualDiscount = Math.min(
        manualDiscount,
        subtotal
    );

    const adjustedSubtotal = roundMoney(
        subtotal -
        manualDiscount +
        manualSurcharge
    );

    // =====================================
    // TAXA DE SERVIÇO ONLINE
    // =====================================

    let serviceFee = 0;

    let serviceFeeDetails = {
        type: "fixed",
        value: 0,
        amount: 0
    };

    const config =
        store.onlineOrderSettings?.serviceFee;

    if (channel === "online" && config?.enabled) {
        const configValue = Number(config.value);

        if (
            !Number.isFinite(configValue) ||
            configValue < 0
        ) {
            throw new Error(
                "Taxa de serviço inválida"
            );
        }

        if (config.type === "percentage") {
            serviceFee = roundMoney(
                subtotal * (configValue / 100)
            );
        }

        if (config.type === "fixed") {
            serviceFee = roundMoney(
                configValue
            );
        }

        serviceFeeDetails = {
            type: config.type,
            value: configValue,
            amount: serviceFee
        };
    }

    // =====================================
    // TAXA DE ENTREGA
    // =====================================

    let calculatedDeliveryFee = 0;

    if (channel === "online") {
        calculatedDeliveryFee = Number(
            deliveryFee
        );

        if (
            !Number.isFinite(calculatedDeliveryFee) ||
            calculatedDeliveryFee < 0
        ) {
            throw new Error(
                "Taxa de entrega inválida"
            );
        }

        calculatedDeliveryFee = roundMoney(
            calculatedDeliveryFee
        );
    }

    // =====================================
    // TOTAL FINAL
    // =====================================

    const total = roundMoney(
        adjustedSubtotal +
        serviceFee +
        calculatedDeliveryFee
    );

    return {
        store: storeId,
        channel,
        items: calculatedItems,
        originalSubtotal,
        promotionDiscount,
        subtotal,
        manualDiscount,
        manualSurcharge,
        adjustedSubtotal,
        serviceFee,
        serviceFeeDetails,
        deliveryFee: calculatedDeliveryFee,
        total
    };
}

// =====================================
// CALCULAR CARRINHO — CONSULTA NORMAL
// =====================================

// Preservar a compatibilidade com todos
// os controllers que já utilizam este
// módulo.
//
// Nenhum custo é incluído no retorno.

async function calculateCart(options) {
    return calculateCartInternal(
        options,
        false
    );
}

// =====================================
// CALCULAR CARRINHO — REGISTRO INTERNO
// =====================================

// Utilizar exclusivamente nos controllers
// responsáveis por registrar os pedidos.
//
// O custo histórico será incluído nos
// itens e posteriormente armazenado
// no model Order.
//
// Não retornar o resultado interno
// diretamente em respostas públicas.

calculateCart.forOrder = async function (options) {
    return calculateCartInternal(
        options,
        true
    );
};

// =====================================
// EXPORTAR
// =====================================

module.exports = calculateCart;

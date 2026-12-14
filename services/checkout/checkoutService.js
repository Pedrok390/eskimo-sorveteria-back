
const mongoose = require("mongoose");
const { createHmac } = require("node:crypto");

const Checkout = require("../../models/checkouts");
const Store = require("../../models/stores");

const {
    assertOnlineCheckoutAllowed,
    confirmOnlineCheckoutAllowed
} = require("../stores/onlineCheckoutAccess");

const calculateCart = require(
    "../../utils/calculateCart"
);

const { toCents } = require("../../utils/money");

const {
    normalizeCpf,
    isValidCpf
} = require("../../utils/cpf");

const {

    quoteForV2Delivery

} = require("../delivery/checkoutFinancialQuote");

const {

    readDeliverySettings

} = require("../delivery/deliverySettingsPolicy");

// =====================================
// ERROS
// =====================================

function checkoutError(
    message,
    statusCode = 400,
    code = null
) {

    return Object.assign(
        new Error(message),
        { statusCode, code }
    );
}

// =====================================
// NORMALIZAR ITENS
// =====================================

function normalizeItems(items) {

    if (
        !Array.isArray(items) ||
        items.length === 0 ||
        items.length > 50
    ) {
        throw checkoutError(
            "Carrinho inválido"
        );
    }

    const groupedItems = new Map();

    for (const item of items) {

        if (
            !item ||
            !mongoose.isValidObjectId(item.productId) ||
            !Number.isSafeInteger(item.quantity) ||
            item.quantity < 1 ||
            item.quantity > 100
        ) {
            throw checkoutError(
                "Produto ou quantidade inválida"
            );
        }

        const productId =
            String(item.productId).toLowerCase();

        const quantity =
            (groupedItems.get(productId) || 0) +
            item.quantity;

        if (quantity > 100) {

            throw checkoutError(
                "Quantidade máxima por produto excedida"
            );
        }

        groupedItems.set(
            productId,
            quantity
        );
    }

    return Array.from(
        groupedItems.entries()
    ).map(([productId, quantity]) => ({

        productId,
        quantity

    })).sort((a, b) =>

        a.productId.localeCompare(b.productId)

    );
}

// =====================================
// ASSINATURA DA SOLICITAÇÃO
// =====================================

function generateRequestHash(data) {

    const secret =
        process.env.PIX_REQUEST_HASH_SECRET;

    if (
        !secret ||
        !/^[a-f0-9]{64}$/i.test(secret)
    ) {
        throw checkoutError(
            "Configuração de segurança indisponível",
            500
        );
    }

    return createHmac(
        "sha256",
        Buffer.from(secret, "hex")
    )
        .update(JSON.stringify(data))
        .digest("hex");
}

// =====================================
// VALIDAR CHECKOUT EXISTENTE
// =====================================

function validateExistingCheckout(
    checkout,
    requestHash
) {

    if (checkout.requestHash !== requestHash) {

        throw checkoutError(
            "Identificador já utilizado com outros dados",
            409,
            "CHECKOUT_REQUEST_CONFLICT"
        );
    }

    return checkout;
}

// =====================================
// PREPARAR CHECKOUT ONLINE
// =====================================

async function prepareOnlineCheckout({

    client,

    storeId,

    addressId,

    items,

    cpf,

    fiscalRecipientCpf = null,

    requestId,

    expectedAmountInCents,

    method = "pix"

}) {

    // NOVA ARQUITETURA RESTRITA A TESTES

    if (
        process.env.PAYMENTS_V2_ENABLED !== "true" ||
        String(storeId) !== process.env.MP_TEST_STORE_ID
    ) {
        throw checkoutError(
            "Checkout V2 indisponível",
            503
        );
    }

    // CLIENTE AUTENTICADO PELO BACKEND

    if (!client?._id || !client.active) {

        throw checkoutError(
            "Cliente não autenticado ou inativo",
            401
        );
    }

    // VALIDAR IDENTIFICADORES

    const uuidRegex =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    if (
        !mongoose.isValidObjectId(storeId) ||
        !mongoose.isValidObjectId(addressId) ||
        typeof requestId !== "string" ||
        !uuidRegex.test(requestId)
    ) {
        throw checkoutError(
            "Identificadores inválidos"
        );
    }

    if (
        !Number.isSafeInteger(expectedAmountInCents) ||
        expectedAmountInCents <= 0
    ) {
        throw checkoutError(
            "Valor esperado inválido"
        );
    }

    // POR ENQUANTO, SOMENTE PIX ONLINE

    if (method !== "pix") {

        throw checkoutError(
            "Forma de pagamento indisponível"
        );
    }

    const normalizedCpf =
        normalizeCpf(cpf);

    if (!isValidCpf(normalizedCpf)) {

        throw checkoutError(
            "Informe um CPF válido"
        );
    }

    let normalizedFiscalCpf = null;

    if (
        fiscalRecipientCpf !== null &&
        fiscalRecipientCpf !== undefined &&
        fiscalRecipientCpf !== ""
    ) {

        const fiscalValidator =
            require("../../utils/validateCpf");

        normalizedFiscalCpf =
            fiscalValidator.normalizeCpf(
                fiscalRecipientCpf
            );

        if (
            !normalizedFiscalCpf ||
            !fiscalValidator.isValidCpf(
                normalizedFiscalCpf
            )
        ) {

            throw checkoutError(
                "CPF do destinatario fiscal invalido"
            );
        }
    }

    const normalizedItems =
        normalizeItems(items);

    // GERAR ASSINATURA

    const requestHash =
        generateRequestHash({

            version: 2,

            clientId: String(client._id),

            storeId: String(storeId).toLowerCase(),

            addressId: String(addressId).toLowerCase(),

            items: normalizedItems,

            method,

            cpf: normalizedCpf,

            ...(normalizedFiscalCpf

                ? {
                    fiscalRecipientCpf:
                        normalizedFiscalCpf
                }

                : {}),

            expectedAmountInCents

        });

    const filter = {

        client: client._id,

        store: storeId,

        requestId

    };

    // IMPEDIR CHECKOUT DUPLICADO

    const existing =
        await Checkout.findOne(filter);

    if (existing) {

        return validateExistingCheckout(
            existing,
            requestHash
        );
    }

    // VALIDAR LOJA

    const store =
        await Store.findById(storeId);

    if (!store || !store.active) {

        throw checkoutError(
            "Loja indisponível",
            404
        );
    }

    assertOnlineCheckoutAllowed(

        store,

        new Date(),

        {

            customerId: client._id,

            expectedProvider:
                readDeliverySettings(store).provider
        }
    );

    if (
        store.onlineOrderSettings
            ?.paymentMethods
            ?.pix
            ?.enabled === false
    ) {
        throw checkoutError(
            "Pix indisponível nesta loja"
        );
    }

    // VALIDAR ENDEREÇO

    const address =
        client.addresses.id(addressId);

    if (!address) {

        throw checkoutError(
            "Endereço não encontrado",
            404
        );
    }

    // VALIDAR CARRINHO ANTES DE COTAR

    await calculateCart({

        storeId,

        items: normalizedItems,

        channel: "online",

        deliveryFee: 0

    });

    // COTAR ENTREGA

    let quote;

    try {

        quote = await quoteForV2Delivery({

            customerId: String(client._id),

            expectedProvider:
                readDeliverySettings(store).provider,

            storeId,

            dropoffAddress:
                address.toObject()

        });

    } catch (error) {

        if (error.code === "DELIVERY_UNAVAILABLE") {

            throw error;
        }

        throw checkoutError(
            "Não foi possível consultar a entrega",
            502
        );
    }

    if (

        quote.previewOnly === true ||

        (

            typeof quote.quoteId === "string" &&

            quote.quoteId.startsWith("preview_")

        )

    ) {

        throw checkoutError(

            "Cotacao experimental nao permite pagamento.",

            409,

            "DELIVERY_UNAVAILABLE"
        );
    }

    const quoteExpiresAt =
        new Date(quote.expiresAt);

    if (
        quote.currency !== "BRL" ||
        !quote.quoteId ||
        !Number.isSafeInteger(quote.feeInCents) ||
        quote.feeInCents < 0 ||
        !Number.isFinite(quoteExpiresAt.getTime()) ||
        quoteExpiresAt.getTime() <= Date.now()
    ) {
        throw checkoutError(
            "Cotação de entrega inválida",
            502
        );
    }

    // CALCULAR TOTAL DEFINITIVO

    const calculated =
        await calculateCart.forOrder({

            storeId,

            items: normalizedItems,

            channel: "online",

            deliveryFee:
                quote.feeInCents / 100

        });

    const amountInCents =
        toCents(calculated.total);

    if (amountInCents <= 0) {

        throw checkoutError(
            "Valor do pedido inválido"
        );
    }

    // CONFIRMAR VALOR ACEITO PELO CLIENTE

    if (amountInCents !== expectedAmountInCents) {

        const error = checkoutError(

            "O valor do pedido foi atualizado. " +
            "Confira o novo total.",

            409,

            "CHECKOUT_AMOUNT_CHANGED"

        );

        error.details = {

            expectedAmountInCents,

            currentAmountInCents:
                amountInCents,

            cartCalculation: {
                ...calculated,
                items: calculated.items.map(item => {
                    const { unitCostInCents, ...publicItem } = item;
                    return publicItem;
                })
            },

            delivery: {
                feeInCents: quote.feeInCents,
                expiresAt: quoteExpiresAt
            }

        };

        throw error;
    }

    if (quoteExpiresAt.getTime() <= Date.now()) {

        throw checkoutError(
            "A cotação de entrega expirou",
            409
        );
    }

    // CRIAR CHECKOUT

    await confirmOnlineCheckoutAllowed(

        storeId,

        {

            checkoutContext: {

                customerId: client._id,

                expectedProvider: quote.provider
            }
        }
    );

    try {

        return await Checkout.create({

            client: client._id,

            store: storeId,

            channel: "online",

            requestId,

            requestHash,

            fiscalRecipientCpf:
                normalizedFiscalCpf,

            fiscalRecipientConfirmed:
                normalizedFiscalCpf !== null,

            customerSnapshot: {

                name: client.name,

                phone: client.phone

            },

            cartCalculation: calculated,

            amountInCents,

            currency: "BRL",

            fulfillmentMethod: "delivery",

            addressId: address._id,

            deliveryAddress:
                address.toObject(),

            delivery: {

                provider: quote.provider,

                quoteId: quote.quoteId,

                expiresAt: quoteExpiresAt,

                feeInCents: quote.feeInCents

            },

            status: "open",

            expiresAt: quoteExpiresAt

        });

    } catch (error) {

        // TRATAR REQUISIÇÕES SIMULTÂNEAS

        if (error.code === 11000) {

            const duplicated =
                await Checkout.findOne(filter);

            if (duplicated) {

                return validateExistingCheckout(
                    duplicated,
                    requestHash
                );
            }
        }

        throw error;
    }
}

module.exports = {

    prepareOnlineCheckout

};


const mongoose = require("mongoose");

const calculateCart = require("../utils/calculateCart");
const { createUberQuote } = require("../services/uber/uberQuotes");

module.exports.quoteDelivery = async (req, res, next) => {
    const { storeId, addressId, items } = req.body || {};

    if (
        !mongoose.isValidObjectId(storeId) ||
        !mongoose.isValidObjectId(addressId)
    ) {
        return res.status(400).send({
            message: "Loja ou endereço inválido"
        });
    }

    if (
        !Array.isArray(items) ||
        items.length === 0 ||
        items.length > 50 ||
        !items.every((item) =>
            mongoose.isValidObjectId(item.productId) &&
            Number.isInteger(item.quantity) &&
            item.quantity >= 1 &&
            item.quantity <= 100
        )
    ) {
        return res.status(400).send({
            message: "Itens do carrinho inválidos"
        });
    }

    // O endereço deve pertencer ao cliente autenticado.
    // Não confiamos em um endereço enviado pelo navegador.
    const address = req.client.addresses.id(addressId);

    if (!address) {
        return res.status(404).send({
            message: "Endereço não encontrado na sua conta"
        });
    }

    try {
        // Valida estoque, preço e disponibilidade antes
        // de solicitar uma cotação externa.
        await calculateCart({
            storeId,
            items,
            channel: "online",
            deliveryFee: 0
        });
    } catch (error) {
        return res.status(400).send({
            message: error.message
        });
    }

    let quote;

    try {
        quote = await createUberQuote({
            storeId,
            dropoffAddress: address.toObject()
        });
    } catch (error) {
        console.error("Falha na cotação da Uber:", error.message);

        if (/address_undeliverable/i.test(error.message)) {
            return res.status(422).send({
                message: "A entrega não está disponível para este endereço"
            });
        }

        return res.status(502).send({
            message: "Não foi possível consultar o frete agora"
        });
    }

    const expiresAt = Date.parse(quote.expiresAt);

    if (
        quote.currency !== "BRL" ||
        !Number.isSafeInteger(quote.feeInCents) ||
        quote.feeInCents < 0 ||
        !quote.quoteId ||
        !Number.isFinite(expiresAt) ||
        expiresAt <= Date.now()
    ) {
        return res.status(502).send({
            message: "A cotação de entrega retornou dados inválidos"
        });
    }

    try {
        // Calcula novamente o pedido com o frete
        // obtido diretamente da Uber.
        const cartCalculation = await calculateCart({
            storeId,
            items,
            channel: "online",
            deliveryFee: quote.feeInCents / 100
        });

        return res.send({
            provider: "uber_direct",
            quoteId: quote.quoteId,
            currency: "BRL",
            deliveryFee: quote.feeInCents / 100,
            durationMinutes: quote.durationMinutes,
            expiresAt: quote.expiresAt,
            cartCalculation
        });
    } catch (error) {
        error.statusCode = 400;
        return next(error);
    }
};

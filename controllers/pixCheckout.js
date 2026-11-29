
const mongoose = require("mongoose");
const { createHash } = require("node:crypto");

const Store = require("../models/stores");
const PixCheckout = require("../models/pixCheckouts");
const calculateCart = require("../utils/calculateCart");

const {
    createUberQuote
} = require("../services/uber/uberQuotes");

const {
    createPixPayment
} = require("../services/payments/mercadoPagoPix");

// =====================================
// RETORNO PÚBLICO DA TENTATIVA
// =====================================

function serializeCheckout(checkout) {
    return {
        checkoutId: String(checkout._id),
        status: checkout.status,
        amount: checkout.amountInCents / 100,
        deliveryFee:
            checkout.delivery.feeInCents / 100,

        deliveryQuoteExpiresAt:
            checkout.delivery.expiresAt,

        payment: {
            provider: checkout.payment.provider,
            method: checkout.payment.method,
            status: checkout.payment.status,
            qrCode: checkout.payment.qrCode,
            qrCodeBase64:
                checkout.payment.qrCodeBase64,
            ticketUrl: checkout.payment.ticketUrl,
            expiresAt: checkout.payment.expiresAt
        }
    };
}

// =====================================
// INICIAR CHECKOUT PIX
// =====================================

module.exports.createPixCheckout = async (
    req,
    res,
    next
) => {
    try {
        const {
            storeId,
            addressId,
            items,
            cpf,
            requestId
        } = req.body || {};

        // Validar identificadores
        if (
            !mongoose.isValidObjectId(storeId) ||
            !mongoose.isValidObjectId(addressId) ||
            typeof requestId !== "string" ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId)
        ) {
            return res.status(400).send({
                message: "Dados do checkout inválidos"
            });
        }

        const normalizedCpf =
            String(cpf || "").replace(/\D/g, "");

        if (normalizedCpf.length !== 11) {
            return res.status(400).send({
                message: "Informe um CPF válido"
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
                message: "Carrinho inválido"
            });
        }

        // Normalizar para criar uma assinatura
        const normalizedItems = items.map((item) => ({
            productId:
                String(item.productId).toLowerCase(),
            quantity: item.quantity
        })).sort((a, b) =>
            a.productId.localeCompare(b.productId)
        );

        const requestHash = createHash("sha256")
            .update(JSON.stringify({
                storeId: String(storeId).toLowerCase(),
                addressId: String(addressId).toLowerCase(),
                items: normalizedItems,
                cpf: normalizedCpf
            }))
            .digest("hex");

        // =================================
        // EVITAR DUPLICAÇÃO
        // =================================

        const existing = await PixCheckout.findOne({
            client: req.client._id,
            requestId
        });

        if (existing) {
            if (existing.requestHash !== requestHash) {
                return res.status(409).send({
                    message:
                        "Esta tentativa já pertence a outro carrinho"
                });
            }

            return res.status(
                existing.status === "creating" ? 202 : 200
            ).send(serializeCheckout(existing));
        }

        // =================================
        // VALIDAR LOJA E PIX
        // =================================

        const store = await Store.findById(storeId);

        if (!store || !store.active) {
            return res.status(404).send({
                message: "Loja indisponível"
            });
        }

        if (
            store.onlineOrderSettings
                ?.paymentMethods
                ?.pix
                ?.enabled === false
        ) {
            return res.status(400).send({
                message: "Pix não disponível nesta loja"
            });
        }

        // =================================
        // VALIDAR ENDEREÇO DO CLIENTE
        // =================================

        const address =
            req.client.addresses.id(addressId);

        if (!address) {
            return res.status(404).send({
                message: "Endereço não encontrado"
            });
        }

        // =================================
        // VALIDAR CARRINHO
        // =================================

        try {
            await calculateCart({
                storeId,
                items: normalizedItems,
                channel: "online",
                deliveryFee: 0
            });
        } catch (error) {
            return res.status(400).send({
                message: error.message
            });
        }

        // =================================
        // COTAR ENTREGA NO SERVIDOR
        // =================================

        let quote;

        try {
            quote = await createUberQuote({
                storeId,
                dropoffAddress: address.toObject()
            });
        } catch {
            return res.status(502).send({
                message:
                    "Não foi possível consultar a entrega"
            });
        }

        const quoteExpiration =
            Date.parse(quote.expiresAt);

        if (
            quote.currency !== "BRL" ||
            !Number.isSafeInteger(quote.feeInCents) ||
            quote.feeInCents < 0 ||
            !quote.quoteId ||
            !Number.isFinite(quoteExpiration) ||
            quoteExpiration <= Date.now()
        ) {
            return res.status(502).send({
                message: "Cotação de entrega inválida"
            });
        }

        // =================================
        // CALCULAR TOTAL COM FRETE
        // =================================

        const calculated = await calculateCart({
            storeId,
            items: normalizedItems,
            channel: "online",
            deliveryFee: quote.feeInCents / 100
        });

        const amountInCents =
            Math.round(calculated.total * 100);

        if (
            !Number.isSafeInteger(amountInCents) ||
            amountInCents <= 0
        ) {
            return res.status(400).send({
                message: "Total do pedido inválido"
            });
        }

        // =================================
        // CRIAR REGISTRO PERSISTENTE
        // =================================

        let checkout;

        try {
            checkout = await PixCheckout.create({
                client: req.client._id,
                store: storeId,
                addressId,
                requestId,
                requestHash,
                cartCalculation: calculated,
                deliveryAddress: address.toObject(),
                amountInCents,

                delivery: {
                    provider: "uber_direct",
                    quoteId: quote.quoteId,
                    expiresAt: new Date(quoteExpiration),
                    feeInCents: quote.feeInCents
                },

                status: "creating"
            });
        } catch (error) {
            if (error.code === 11000) {
                const duplicate =
                    await PixCheckout.findOne({
                        client: req.client._id,
                        requestId
                    });

                if (duplicate) {
                    if (duplicate.requestHash !== requestHash) {
                        return res.status(409).send({
                            message: "Tentativa já utilizada"
                        });
                    }

                    return res.status(202).send(
                        serializeCheckout(duplicate)
                    );
                }
            }

            throw error;
        }

        // =================================
        // CRIAR PIX NO MERCADO PAGO
        // =================================

        try {
            const payment = await createPixPayment({
                amountInCents,
                email: req.client.email,
                cpf: normalizedCpf,

                externalReference:
                    `eskimo:${checkout._id}`,

                idempotencyKey:
                    `eskimo-pix-${checkout._id}`
            });

            checkout.payment.paymentId =
                payment.paymentId;

            checkout.payment.status =
                payment.status;

            checkout.payment.qrCode =
                payment.qrCode;

            checkout.payment.qrCodeBase64 =
                payment.qrCodeBase64;

            checkout.payment.ticketUrl =
                payment.ticketUrl;

            checkout.payment.expiresAt =
                new Date(payment.expiresAt);

            checkout.status = "awaiting_payment";

            await checkout.save();

            return res.status(201).send(
                serializeCheckout(checkout)
            );

        } catch (error) {
            // Pode ter havido cobrança mesmo se a
            // resposta do provedor falhou.
            // Nunca criar outra cobrança com uma
            // chave de idempotência diferente.
            checkout.status = "needs_review";

            try {
                await checkout.save();
            } catch (saveError) {
                console.error(
                    "Falha ao salvar tentativa Pix:",
                    saveError
                );
            }

            console.error(
                "Falha ao iniciar Pix:",
                error.message
            );

            return res.status(502).send({
                message:
                    "Não foi possível concluir a geração do Pix. " +
                    "Esta tentativa precisa ser verificada antes de repetir."
            });
        }

    } catch (error) {
        next(error);
    }
};

// =====================================
// CONSULTAR A PRÓPRIA TENTATIVA
// =====================================

module.exports.getPixCheckout = async (
    req,
    res,
    next
) => {
    try {
        if (
            !mongoose.isValidObjectId(
                req.params.checkoutId
            )
        ) {
            return res.status(400).send({
                message: "Checkout inválido"
            });
        }

        const checkout = await PixCheckout.findOne({
            _id: req.params.checkoutId,
            client: req.client._id
        });

        if (!checkout) {
            return res.status(404).send({
                message: "Checkout não encontrado"
            });
        }

        return res.send(
            serializeCheckout(checkout)
        );

    } catch (error) {
        next(error);
    }
};

const { validateOnlineItems } = require("../utils/onlineCartSecurity");


const mongoose = require("mongoose");
const { createHmac } = require("node:crypto");

const Store = require("../models/stores");

const {
    assertOnlineCheckoutAllowed,
    confirmOnlineCheckoutAllowed
} = require("../services/stores/onlineCheckoutAccess");
const PixCheckout = require("../models/pixCheckouts");
const calculateCart = require("../utils/calculateCart");
const {
    syncPixPayment
} = require("../services/payments/syncPixPayment");

const {
    normalizeCpf,
    isValidCpf
} = require("../utils/cpf");

const {
    quoteForNewDelivery
} = require("../services/delivery/deliveryProvider");

const {
    createPixPayment
} = require("../services/payments/mercadoPagoPix");

// =====================================
// GERAR ASSINATURA SEGURA DA TENTATIVA
// =====================================

function generateRequestHash(data) {
    const secret = process.env.PIX_REQUEST_HASH_SECRET;

    if (!secret || !/^[a-f0-9]{64}$/i.test(secret)) {
        const error = new Error(
            "Configuração de segurança do Pix indisponível"
        );

        error.statusCode = 500;

        throw error;
    }

    return createHmac(
        "sha256",
        Buffer.from(secret, "hex")
    )
        .update(JSON.stringify(data))
        .digest("hex");
}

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
        },
        statusDetail: checkout.payment.statusDetail,
        approvedAt: checkout.payment.approvedAt,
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
            requestId,
            expectedAmountInCents
        } = req.body || {};

        // =================================
        // VALIDAR IDENTIFICADORES
        // =================================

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

        if (
            !Number.isSafeInteger(expectedAmountInCents) ||
            expectedAmountInCents <= 0
        ) {
            return res.status(400).send({
                code: "INVALID_EXPECTED_AMOUNT",
                message: "Valor do checkout inválido"
            });
        }

        // =================================
        // VALIDAR CPF
        // =================================

        const normalizedCpf = normalizeCpf(cpf);

        if (!isValidCpf(normalizedCpf)) {
            return res.status(400).send({
                message: "Informe um CPF válido"
            });
        }

        // =================================
        // VALIDAR ITENS
        // =================================

        const itemValidation = validateOnlineItems(items);

        if (!itemValidation.valid) {

            return res.status(400).send({
                code: itemValidation.code,
                message: "Carrinho inválido"
            });
        }

        // =================================
        // NORMALIZAR ITENS
        // =================================

        const normalizedItems = itemValidation.items.map((item) => ({
            productId:
                String(item.productId).toLowerCase(),

            quantity: item.quantity

        })).sort((a, b) =>
            a.productId.localeCompare(b.productId)
        );

        // =================================
        // GERAR ASSINATURA HMAC-SHA256
        // =================================

        const requestHash = generateRequestHash({
            storeId: String(storeId).toLowerCase(),
            addressId: String(addressId).toLowerCase(),
            items: normalizedItems,
            cpf: normalizedCpf,
            expectedAmountInCents
        });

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
                        "Esta tentativa já está vinculada a outros dados ou utiliza uma assinatura anterior"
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

        assertOnlineCheckoutAllowed(store);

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
            quote = await quoteForNewDelivery({
                storeId,
                dropoffAddress: address.toObject()
            });

        } catch (error) {

            if (error.code === "DELIVERY_UNAVAILABLE") {

                return res.status(409).send({

                    code: error.code,

                    message: error.message
                });
            }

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
        // VALIDAR VALOR ACEITO PELO CLIENTE
        // =================================

        if (amountInCents !== expectedAmountInCents) {
            return res.status(409).send({
                code: "CHECKOUT_AMOUNT_CHANGED",

                message:
                    "O valor do pedido foi atualizado. " +
                    "Confira o novo total antes de continuar.",

                expectedAmountInCents,
                currentAmountInCents: amountInCents,

                cartCalculation: calculated,

                delivery: {
                    feeInCents: quote.feeInCents,
                    expiresAt: quote.expiresAt
                }
            });
        }


        // =================================
        // CRIAR REGISTRO PERSISTENTE
        // =================================

        await confirmOnlineCheckoutAllowed(storeId);

        if (quoteExpiration <= Date.now()) {

            return res.status(409).send({
                code: "DELIVERY_QUOTE_EXPIRED",
                message: "A cota\u00e7\u00e3o de entrega expirou. Atualize o frete."
            });
        }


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
                    provider: quote.provider,
                    quoteId: quote.quoteId,

                    expiresAt:
                        new Date(quoteExpiration),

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
                    if (
                        duplicate.requestHash !== requestHash
                    ) {
                        return res.status(409).send({
                            message:
                                "Tentativa já utilizada com outros dados"
                        });
                    }

                    return res.status(
                        duplicate.status === "creating"
                            ? 202
                            : 200
                    ).send(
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

            // A cobrança pode ter sido criada mesmo
            // que a resposta do provedor tenha falhado.

            checkout.status = "needs_review";

            try {
                await checkout.save();

            } catch (saveError) {
                console.error(
                    "Falha ao salvar tentativa Pix:",
                    {
                        checkoutId: String(checkout._id),
                        errorName: saveError.name
                    }
                );
            }

            // Não registrar CPF ou dados completos
            // da requisição nos logs.

            console.error(
                "Falha ao iniciar Pix:",
                {
                    checkoutId: String(checkout._id),
                    providerStatus:
                        error.providerStatus || null
                }
            );

            return res.status(502).send({
                message:
                    "Não foi possível concluir a geração do Pix. " +
                    "Esta tentativa precisa ser verificada antes de repetir."
            });
        }

    } catch (error) {

        if (error.code === "ONLINE_STORE_CLOSED") {

            return res.status(409).send({

                code: error.code,

                message: error.message,

                reason: error.reason
            });
        }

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

        let checkout = await PixCheckout.findOne({
            _id: req.params.checkoutId,
            client: req.client._id
        });

        if (!checkout) {
            return res.status(404).send({
                message: "Checkout não encontrado"
            });
        }

        // Consultar o Mercado Pago.

        if (checkout.payment.paymentId) {
            checkout = await syncPixPayment(
                checkout
            );
        }

        return res.send(
            serializeCheckout(checkout)
        );

    } catch (error) {
        next(error);
    }
};



module.exports.getPixCheckoutByRequestId = async (
    req,
    res,
    next
) => {
    try {
        const { requestId } = req.params;

        const uuidRegex =
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

        if (!uuidRegex.test(requestId)) {
            return res.status(400).send({
                message: "Identificador da tentativa inválido"
            });
        }

        let checkout = await PixCheckout.findOne({
            client: req.client._id,
            requestId
        });

        if (!checkout) {
            return res.status(404).send({
                code: "CHECKOUT_NOT_FOUND",
                message: "Tentativa de pagamento não encontrada"
            });
        }
        if (checkout.payment.paymentId) {
            checkout = await syncPixPayment(checkout);
        }
        return res.send(
            serializeCheckout(checkout)
        );

    } catch (error) {
        next(error);
    }
};

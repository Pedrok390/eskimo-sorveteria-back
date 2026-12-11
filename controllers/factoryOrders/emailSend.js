const { factoryEmailScope } = require("../../utils/factoryOrders/emailSettings");

const { factoryEmailPreviewError, buildFactoryOrderEmailPreview } = require("../../services/factoryOrders/emailPreview");

const { factoryOrderEmailDeliveryPolicy } = require("../../utils/factoryOrders/emailPolicy");

const { reserveFactoryOrderDispatch, transitionFactoryOrderDispatch } = require("../../services/factoryOrders/dispatchState");

const { serializeFactoryDispatch } = require("../../utils/factoryOrders/dispatchSerialization");

const { requestFactoryResend } = require("../../services/factoryOrders/resend");

module.exports.sendFactoryOrderEmail =
    async function sendFactoryOrderEmail(
        req,
        res,
        next
    ) {

        try {

            res.set(
                "Cache-Control",
                "private, no-store"
            );

            const scope =
                factoryEmailScope(req);

            if (!scope) {

                throw factoryEmailPreviewError(
                    403,
                    "Acesso não autorizado."
                );
            }

            const input =
                req.body;

            const allowed = [
                "revision",
                "previewToken",
                "confirmed"
            ];

            if (

                !input ||

                typeof input !== "object" ||

                Array.isArray(input) ||

                Object.keys(input).some(
                    key => !allowed.includes(key)
                ) ||

                !Number.isSafeInteger(input.revision) ||

                input.revision < 1 ||

                input.confirmed !== true ||

                typeof input.previewToken !== "string" ||

                !/^[a-f0-9]{64}$/
                    .test(input.previewToken)

            ) {

                throw factoryEmailPreviewError(

                    400,

                    "Confirmação de envio inválida."
                );
            }

            // =====================================
            // VALIDAR AMBIENTE
            // =====================================

            const delivery =
                factoryOrderEmailDeliveryPolicy();

            if (delivery.mode === "disabled") {

                throw factoryEmailPreviewError(

                    409,

                    "O envio de pedidos está desabilitado neste ambiente."
                );
            }

            // =====================================
            // REGERAR PREVIA E ANEXO
            // =====================================

            const preview =
                await buildFactoryOrderEmailPreview(

                    req,

                    input.revision
                );

            const {
                snapshot,
                generated,
                previewToken
            } = preview;

            if (

                previewToken !==
                    input.previewToken ||

                snapshot.deliveryMode !==
                    delivery.mode ||

                snapshot.from !==
                    delivery.from

            ) {

                throw factoryEmailPreviewError(

                    409,

                    "O pedido ou a configuração mudou. Gere uma nova prévia."
                );
            }

            const {
                createHash,
                randomUUID
            } = require("node:crypto");

            const attachmentHash =
                createHash("sha256")
                    .update(generated.buffer)
                    .digest("hex");

            if (
                attachmentHash !== generated.sha256
            ) {

                throw factoryEmailPreviewError(

                    409,

                    "Integridade do anexo inválida."
                );
            }

            // =====================================
            // MONTAR EMAIL NO BACKEND
            // =====================================

            const payload = {

                from:
                    delivery.from,

                to: [
                    snapshot.recipient
                ],

                subject:
                    snapshot.subject,

                text:
                    snapshot.text,

                attachments: [

                    {

                        filename:
                            snapshot.filename,

                        content:
                            generated.buffer
                                .toString("base64")
                    }
                ],

                tags: [

                    {

                        name: "factory_order",

                        value:
                            snapshot.orderId
                    }
                ]
            };

            if (snapshot.cc.length) {
                payload.cc = snapshot.cc;
            }

            if (snapshot.replyTo) {
                payload.replyTo =
                    snapshot.replyTo;
            }

            // =====================================
            // RESERVAR ENVIO
            // =====================================

            const dispatch =
                await reserveFactoryOrderDispatch({

                    snapshot,

                    previewToken,

                    actorId:
                        String(req.currentUser._id)
                });

            const transition = (

                from,

                to,

                extra = {}

            ) => transitionFactoryOrderDispatch({

                storeId:
                    snapshot.storeId,

                supplierId:
                    snapshot.supplierId,

                orderId:
                    snapshot.orderId,

                claimId:
                    dispatch.claimId,

                from,

                to,

                ...extra
            });

            // =====================================
            // VERIFICACAO FINAL ANTES DO ENVIO
            // =====================================

            try {

                const Supplier =
                    require("../../models/suppliers");

                const FactoryOrder =
                    require("../../models/factoryOrders");

                const [supplier, order] =
                    await Promise.all([

                        Supplier.exists({

                            ...scope,

                            active: true,

                            "factoryTemplateState.activeTemplateId":
                                snapshot.templateId,

                            "factoryOrderEmail.revision":
                                snapshot.settingsRevision
                        }),

                        FactoryOrder.exists({

                            _id:
                                snapshot.orderId,

                            store:
                                snapshot.storeId,

                            supplier:
                                snapshot.supplierId,

                            revision:
                                snapshot.revision,

                            status: "draft",

                            "emailDispatch.claimId":
                                dispatch.claimId,

                            "emailDispatch.status":
                                "reserved"
                        })
                    ]);

                const finalPolicy =
                    factoryOrderEmailDeliveryPolicy();

                if (

                    !supplier ||

                    !order ||

                    finalPolicy.mode !==
                        delivery.mode ||

                    finalPolicy.from !==
                        delivery.from

                ) {

                    throw new Error(
                        "PREFLIGHT_FAILED"
                    );
                }

            } catch {

                const rejected =
                    await transition(

                        "reserved",

                        "rejected",

                        {
                            errorCode:
                                "PREFLIGHT_FAILED"
                        }
                    );

                return res.status(409).json({

                    message:

                        "O envio foi bloqueado antes de contactar o provedor.",

                    dispatch:
                        serializeFactoryDispatch(
                            rejected
                        )
                });
            }

            // =====================================
            // REGISTRAR INICIO DO ENVIO
            // =====================================

            await transition(
                "reserved",
                "sending"
            );

            let providerId;

            try {

                if (delivery.mode === "simulation") {

                    // Nenhuma chamada de rede
                    // acontece neste modo.

                    providerId =
                        "simulado-" + randomUUID();

                } else if (
                    delivery.mode === "live"
                ) {

                    providerId =
                        await requestFactoryResend(

                            payload,

                            dispatch.idempotencyKey
                        );

                } else {

                    throw new Error(
                        "DELIVERY_DISABLED"
                    );
                }

            } catch {

                // Uma falha de comunicação não
                // comprova que o email não saiu.
                // Não tentar enviar novamente.

                const uncertain =
                    await transition(

                        "sending",

                        "uncertain",

                        {
                            errorCode:
                                "PROVIDER_NOT_CONFIRMED"
                        }
                    );

                return res.status(202).json({

                    message:

                        "O resultado do envio é incerto. Não tente reenviar o pedido.",

                    dispatch:
                        serializeFactoryDispatch(
                            uncertain
                        )
                });
            }

            // =====================================
            // REGISTRAR ACEITE
            // =====================================

            const accepted =
                await transition(

                    "sending",

                    "accepted",

                    {
                        providerId
                    }
                );

            return res.json({

                storeId:
                    snapshot.storeId,

                supplierId:
                    snapshot.supplierId,

                orderId:
                    snapshot.orderId,

                revision:
                    snapshot.revision,

                message:

                    delivery.mode === "simulation"

                        ? "Envio simulado com sucesso. Nenhum e-mail real foi enviado."

                        : "Pedido aceito pelo serviço de e-mail.",

                dispatch:
                    serializeFactoryDispatch(
                        accepted
                    )
            });

        } catch (error) {

            if (

                [400, 403, 404, 409]
                    .includes(error.statusCode)

            ) {

                return res.status(
                    error.statusCode
                ).json({

                    message:
                        error.message
                });
            }

            // Se houver falha ao registrar o
            // aceite, o pedido permanece travado.
            // Nunca repetir o envio automaticamente.

            return next(error);
        }
    };


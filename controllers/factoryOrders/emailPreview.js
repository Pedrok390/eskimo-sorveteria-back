const { factoryEmailPreviewError, buildFactoryOrderEmailPreview } = require("../../services/factoryOrders/emailPreview");

module.exports.previewFactoryOrderEmail =
    async function previewFactoryOrderEmail(
        req,
        res,
        next
    ) {

        try {

            res.set(
                "Cache-Control",
                "private, no-store"
            );

            const rawRevision =
                req.query.revision;

            if (

                typeof rawRevision !== "string" ||

                !/^[1-9]\d*$/
                    .test(rawRevision)

            ) {

                throw factoryEmailPreviewError(

                    400,

                    "Informe a revisão atual do pedido."
                );
            }

            const revision =
                Number(rawRevision);

            const result =
                await buildFactoryOrderEmailPreview(
                    req,
                    revision
                );

            const {
                snapshot,
                previewToken,
                generated
            } = result;

            return res.json({

                storeId:
                    snapshot.storeId,

                supplierId:
                    snapshot.supplierId,

                orderId:
                    snapshot.orderId,

                revision,

                settingsRevision:
                    snapshot.settingsRevision,

                templateVersion:
                    snapshot.templateVersion,

                previewToken,

                email: {

                    to:
                        snapshot.recipient,

                    cc:
                        snapshot.cc,

                    replyTo:
                        snapshot.replyTo,

                    subject:
                        snapshot.subject,

                    text:
                        snapshot.text
                },

                attachment: {

                    filename:
                        snapshot.filename,

                    contentType:
                        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",

                    size:
                        generated.buffer.length,

                    formulasVerified:
                        generated.audit
                            .formulaRecalculationVerified
                },

                totals:
                    snapshot.totals,

                delivery: {

                    mode:
                        snapshot.deliveryMode,

                    from:
                        snapshot.from,

                    canSend:
                        snapshot.deliveryMode !== "disabled"
                },

                previewOnly: true,

                emailSent: false
            });

        } catch (error) {

            if (

                [400, 403, 404, 409]
                    .includes(error.statusCode)

            ) {

                return res.status(
                    error.statusCode
                ).json({

                    message: error.message
                });
            }

            return next(error);
        }
    };


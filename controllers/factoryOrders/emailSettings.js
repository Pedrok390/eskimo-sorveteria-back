const {
    factoryEmailValidationError,
    normalizeFactoryEmail,
    factoryEmailScope,
    serializeFactoryEmailSettings
} = require("../../utils/factoryOrders/emailSettings");

module.exports.getFactoryOrderEmailSettings =
    async function getFactoryOrderEmailSettings(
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

                return res.status(403).json({

                    message:
                        "Acesso não autorizado."
                });
            }

            const Supplier =
                require("../../models/suppliers");

            const supplier =
                await Supplier.findOne(scope)
                    .lean();

            if (!supplier) {

                return res.status(404).json({

                    message:
                        "Fornecedor não encontrado."
                });
            }

            return res.json(
                serializeFactoryEmailSettings(
                    req,
                    supplier
                )
            );

        } catch (error) {

            return next(error);
        }
    };

// =====================================
// SALVAR CONFIGURACAO
// =====================================

module.exports.updateFactoryOrderEmailSettings =
    async function updateFactoryOrderEmailSettings(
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

                return res.status(403).json({

                    message:
                        "Acesso não autorizado."
                });
            }

            const input = req.body;

            const allowed = [
                "recipient",
                "cc",
                "replyTo",
                "expectedRevision"
            ];

            if (

                !input ||

                typeof input !== "object" ||

                Array.isArray(input) ||

                Object.keys(input).some(
                    key => !allowed.includes(key)
                ) ||

                allowed.some(
                    key => !Object.hasOwn(input, key)
                )

            ) {

                throw factoryEmailValidationError(
                    "Configuração inválida."
                );
            }

            const revision =
                input.expectedRevision;

            if (

                !Number.isSafeInteger(revision) ||

                revision < 0 ||

                revision >= Number.MAX_SAFE_INTEGER

            ) {

                throw factoryEmailValidationError(
                    "Revisão da configuração inválida."
                );
            }

            const recipient =
                normalizeFactoryEmail(
                    input.recipient
                );

            const replyTo =
                normalizeFactoryEmail(
                    input.replyTo
                );

            if (

                !Array.isArray(input.cc) ||

                input.cc.length > 5

            ) {

                throw factoryEmailValidationError(
                    "Informe até cinco e-mails em cópia."
                );
            }

            const cc =
                input.cc.map(normalizeFactoryEmail);

            if (cc.some(email => !email)) {

                throw factoryEmailValidationError(
                    "E-mail em cópia inválido."
                );
            }

            const recipients = [
                recipient,
                ...cc
            ]
                .filter(Boolean)
                .map(email => email.toLowerCase());

            if (

                new Set(recipients).size !==
                recipients.length

            ) {

                throw factoryEmailValidationError(
                    "Destinatários duplicados."
                );
            }

            if (
                !recipient &&
                (cc.length || replyTo)
            ) {

                throw factoryEmailValidationError(
                    "Informe primeiro o destinatário principal."
                );
            }

            const Supplier =
                require("../../models/suppliers");

            const current =
                await Supplier.findOne(scope)
                    .lean();

            if (!current) {

                return res.status(404).json({

                    message:
                        "Fornecedor não encontrado."
                });
            }

            if (!current.active) {

                return res.status(409).json({

                    message:
                        "Fornecedor inativo."
                });
            }

            const currentRevision =
                current.factoryOrderEmail
                    ?.revision ?? 0;

            if (currentRevision !== revision) {

                return res.status(409).json({

                    message:
                        "A configuração foi atualizada. Recarregue os dados."
                });
            }

            // Controle de concorrencia.
            // Fornecedores antigos podem ainda
            // nao possuir a configuracao.

            const revisionFilter =

                revision === 0

                    ? {

                        $or: [

                            {
                                "factoryOrderEmail.revision": 0
                            },

                            {
                                "factoryOrderEmail.revision": {
                                    $exists: false
                                }
                            }
                        ]
                    }

                    : {

                        "factoryOrderEmail.revision":
                            revision
                    };

            const updated =
                await Supplier.findOneAndUpdate(

                    {

                        ...scope,

                        active: true,

                        ...revisionFilter
                    },

                    {

                        $set: {

                            factoryOrderEmail: {

                                recipient,

                                cc,

                                replyTo,

                                revision:
                                    revision + 1,

                                updatedAt:
                                    new Date(),

                                updatedBy:
                                    req.currentUser._id
                            },

                            updatedBy:
                                req.currentUser._id
                        }
                    },

                    {

                        returnDocument: "after",

                        runValidators: true
                    }

                ).lean();

            if (!updated) {

                return res.status(409).json({

                    message:
                        "A configuração mudou durante a atualização."
                });
            }

            return res.json({

                message:
                    "Configuração de e-mail salva.",

                ...serializeFactoryEmailSettings(
                    req,
                    updated
                )
            });

        } catch (error) {

            if (

                error.statusCode === 400 ||

                error.name === "ValidationError"

            ) {

                return res.status(400).json({

                    message:
                        error.message
                });
            }

            return next(error);
        }
    };


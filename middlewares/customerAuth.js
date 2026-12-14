"use strict";

const Client = require("../models/clients");

const {

    getCustomerSessionService

} = require("../services/customerSession");

function createCustomerAuth({

    Client,

    getService

}) {

    return async function customerAuth(
        req,
        res,
        next
    ) {

        res.setHeader(

            "Cache-Control",

            "no-store"
        );

        const authorization =
            req.headers.authorization;

        if (

            typeof authorization !== "string" ||

            !/^Bearer [^\s]+$/.test(
                authorization
            )

        ) {

            return res.status(401).send({

                message:
                    "Autorizacao necessaria."
            });
        }

        const token =
            authorization.slice(7);

        try {

            const service =
                getService();

            const identity =
                await service.authenticate(
                    token
                );

            if (!identity) {

                return res.status(401).send({

                    code:
                        "CUSTOMER_SESSION_INVALID",

                    message:
                        "Sessao invalida ou expirada. Entre novamente."
                });
            }

            const client =
                await Client.findById(

                    identity.customerId
                );

            if (!client) {

                return res.status(401).send({

                    message:
                        "Cliente nao encontrado."
                });
            }

            if (!client.active) {

                return res.status(403).send({

                    message:
                        "Conta do cliente desativada."
                });
            }

            // Preservar contrato das rotas
            // de pedidos, entrega e checkout.

            if (
                (client.passwordVersion ?? 0) !==
                (identity.passwordVersion ?? 0)
            ) {
                return res.status(401).send({
                    code: "CUSTOMER_SESSION_INVALID",
                    message:
                        "Sua senha foi alterada. Entre novamente."
                });
            }

            req.client = client;

            req.customerSession = {

                customerId:
                    identity.customerId,

                sessionId:
                    identity.sessionId
            };

            return next();

        } catch {

            // Falhas internas nao devem
            // liberar acesso nem expor dados.

            return res.status(503).send({

                code:
                    "CUSTOMER_AUTH_UNAVAILABLE",

                message:
                    "Autenticacao temporariamente indisponivel."
            });
        }
    };
}

module.exports = createCustomerAuth({

    Client,

    getService:
        getCustomerSessionService
});

module.exports.createCustomerAuth =
    createCustomerAuth;

"use strict";

function apiErrorHandler(error, req, res, next) {

    if (res.headersSent) {

        return next(error);
    }

    const candidate =
        Number(error?.statusCode || error?.status);

    const status =

        Number.isInteger(candidate) &&
        candidate >= 400 &&
        candidate <= 599

            ? candidate

            : 500;

    res.setHeader("Cache-Control", "no-store");

    // Erros do parser nao devem retornar
    // fragmentos do corpo da requisicao.

    if (error?.type === "entity.parse.failed") {

        return res.status(400).send({
            message: "Corpo da requisicao invalido."
        });
    }

    if (status === 413) {

        return res.status(413).send({
            message: "Requisicao muito grande."
        });
    }

    if (status >= 500) {

        // Nao registrar corpos, tokens,
        // chaves, headers ou mensagens do provedor.

        console.error(
            "[API] Falha interna.",
            { status }
        );

        return res.status(status).send({
            message:
                "N\u00e3o foi poss\u00edvel concluir a opera\u00e7\u00e3o. Tente novamente."
        });
    }

    return res.status(status).send({

        message:

            typeof error?.message === "string" &&
            error.message.length <= 500

                ? error.message

                : "Solicita\u00e7\u00e3o inv\u00e1lida."
    });
}

module.exports = apiErrorHandler;

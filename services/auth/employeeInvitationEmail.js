
"use strict";

const {

    isProduction,

    isLiveBusinessDatabase

} = require("../../config/environment");

function fail(code) {

    throw Object.assign(

        new Error(code),

        { code }
    );
}

function getEmployeeEmailConfiguration(connection) {

    if (

        process.env.EMPLOYEE_EMAIL_ENABLED !== "true" ||

        !isProduction() ||

        !isLiveBusinessDatabase(connection)

    ) {

        fail("EMPLOYEE_EMAIL_DISABLED");
    }

    if (

        !process.env.RESEND_API_KEY ||

        !process.env.EMAIL_FROM ||

        !process.env.ADMIN_URL

    ) {

        fail("EMPLOYEE_EMAIL_CONFIGURATION_INVALID");
    }

    let url;

    try {

        url = new URL(process.env.ADMIN_URL);

    } catch {

        fail("EMPLOYEE_EMAIL_CONFIGURATION_INVALID");
    }

    if (

        url.protocol !== "https:" ||

        url.username ||

        url.password ||

        url.pathname !== "/" ||

        url.search ||

        url.hash

    ) {

        fail("EMPLOYEE_EMAIL_CONFIGURATION_INVALID");
    }

    return {

        from: process.env.EMAIL_FROM,

        loginUrl: new URL(

            "/signin",

            url.origin

        ).href
    };
}

function buildInvitationEmail({

    name,

    email,

    storeName,

    temporaryPassword,

    loginUrl,

    from,

    reset = false,
    recovery = false

}) {

    // Usar texto simples para impedir
    // injecao de HTML nos dados cadastrados.

    const subject = recovery
        ? "Recuperacao de senha - Eskimo Management"
        : reset
            ? "Sua nova senha temporaria - Eskimo"
            : "Seu acesso ao painel Eskimo";

    const text = [

        "Ola, " + name + "!",

        "",

        reset

            ? "Uma nova senha temporaria foi solicitada."

            : "Sua conta de acesso foi criada.",

        "",

        "Unidade: " + storeName,

        "E-mail: " + email,

        "Senha temporaria: " + temporaryPassword,

        "",

        "Acesse: " + loginUrl,

        "",

        recovery
            ? "O codigo temporario possui validade de 15 minutos."
            : "A senha temporaria possui validade de 24 horas.",

        recovery
            ? "Na tela de login, escolha Esqueci minha senha e Ja tenho um codigo."
            : "Entre com a senha temporaria recebida.",

        recovery
            ? "Se voce nao solicitou a recuperacao, ignore este e-mail."
            : "",

        "No primeiro acesso, cadastre uma nova senha pessoal.",

        "Nao compartilhe suas credenciais.",

        "",

        "Em caso de duvidas, procure o responsavel pela unidade.",

        "",

        "Eskimo Sorveteria"

    ].join("\n");

    return {

        from: "Eskimo Sorveteria <" + from + ">",

        to: email,

        subject,

        text
    };
}

async function sendEmployeeInvitation({

    connection,

    invitation

}) {

    const configuration =
        getEmployeeEmailConfiguration(connection);

    const resend =
        require("../../utils/resend");

    const message = buildInvitationEmail({

        ...invitation,

        ...configuration
    });

    try {

        const result =
            await resend.emails.send(message);

        if (

            result?.error ||

            !result?.data?.id

        ) {

            fail("EMPLOYEE_EMAIL_SEND_FAILED");
        }

    } catch {

        // Nao propagar respostas do provedor,
        // credenciais ou conteudo do e-mail.

        fail("EMPLOYEE_EMAIL_SEND_FAILED");
    }

    return true;
}

module.exports = {

    getEmployeeEmailConfiguration,

    buildInvitationEmail,

    sendEmployeeInvitation
};

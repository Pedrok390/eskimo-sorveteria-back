"use strict";

const fs = require("node:fs");
const path = require("node:path");

const LOGO_ID = "eskimo-brand-logo";

const logoPath = path.resolve(

    __dirname,

    "../assets/email/eskimo-logo.png"
);

// =====================================
// IDENTIDADE VISUAL
// =====================================

const colors = Object.freeze({
    "background": "#fbfaf9",
    "white": "#fff",
    "navy": "#19152d",
    "blue": "#be232b",
    "lightBlue": "#f7f5f5",
    "red": "#ed3136",
    "redDark": "#be232b",
    "text": "#19152d",
    "muted": "#686779",
    "border": "#e8e5e7",
    "softRed": "#fff0f0",
    "warningBackground": "#fff5f5",
    "warningText": "#8e2930",
    "successBackground": "#edf8f1",
    "successText": "#247449"
});

// =====================================
// CONTEUDO DOS EMAILS
// =====================================

const templates = Object.freeze({

    registration: {

        subject: "Confirme seu cadastro - Eskimó Campinho",

        badge: "CRIAÇÃO DE CONTA",

        title: "Bem-vindo à Eskimó Campinho!",

        introduction:
            "Está quase tudo pronto para você aproveitar nossas delícias.",

        instruction:
            "Utilize o código abaixo para confirmar seu e-mail e continuar seu cadastro.",

        codeLabel: "SEU CÓDIGO DE CONFIRMAÇÃO",

        security:
            "Se você não solicitou este cadastro, ignore esta mensagem. Nenhuma conta será criada sem a confirmação.",

        hasCode: true
    },

    login: {

        subject: "Seu código de acesso - Eskimó Campinho",

        badge: "ACESSO SEGURO",

        title: "Seu acesso está quase pronto",

        introduction:
            "Recebemos uma solicitação de acesso à sua conta Eskimó Campinho.",

        instruction:
            "Digite o código abaixo na tela de login para continuar.",

        codeLabel: "SEU CÓDIGO DE ACESSO",

        security:
            "Se você não tentou entrar na sua conta, ignore este e-mail. Nunca compartilhe seu código de acesso.",

        hasCode: true
    },

    reset: {

        subject: "Recuperação de senha - Eskimó Campinho",

        badge: "RECUPERAÇÃO DE CONTA",

        title: "Vamos recuperar sua conta",

        introduction:
            "Recebemos uma solicitação para redefinir sua senha.",

        instruction:
            "Confirme o código abaixo para criar uma nova senha com segurança.",

        codeLabel: "SEU CÓDIGO DE RECUPERAÇÃO",

        security:
            "Se você não solicitou a recuperação, ignore esta mensagem. Sua senha permanecerá inalterada.",

        hasCode: true
    },

    passwordChanged: {

        subject: "Sua senha foi alterada - Eskimó Campinho",

        badge: "SEGURANÇA DA CONTA",

        title: "Sua senha foi alterada",

        introduction:
            "A senha da sua conta Eskimó Campinho foi atualizada com sucesso.",

        instruction:
            "Por segurança, suas sessões anteriores foram encerradas. Utilize sua nova senha para entrar novamente.",

        security:
            "Se você não realizou essa alteração, utilize a recuperação de senha do catálogo para proteger sua conta.",

        hasCode: false
    }
});

// =====================================
// ESCAPAR CONTEUDO HTML
// =====================================

function escapeHtml(value) {

    return String(value ?? "")

        .replace(/&/g, "&amp;")

        .replace(/</g, "&lt;")

        .replace(/>/g, "&gt;")

        .replace(/"/g, "&quot;")

        .replace(/'/g, "&#39;");
}

// =====================================
// BLOCO DO CODIGO
// =====================================

// =====================================
// CODIGO DE CONFIRMACAO
// =====================================

function renderCode(template, code) {

    if (!template.hasCode) {

        return [
            '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:26px 0;">',
            '<tr>',
            '<td align="center" style="padding:26px 16px;background:' + colors.successBackground + ';border:1px solid #d7eadc;border-radius:12px;">',

            '<p style="margin:0 0 10px;font-size:12px;font-weight:700;letter-spacing:1px;color:' + colors.successText + ';">',
            'SEGURANÇA DA CONTA',
            '</p>',

            '<p style="margin:0 0 8px;font-size:22px;line-height:1.4;font-weight:700;color:' + colors.successText + ';">',
            'Alteração concluída',
            '</p>',

            '<p style="margin:0;font-size:13px;line-height:1.7;color:' + colors.successText + ';">',
            'Sua nova senha já pode ser utilizada.',
            '</p>',

            '</td>',
            '</tr>',
            '</table>'
        ].join("");
    }

    if (

        typeof code !== "string" ||

        !/^\d{6}$/.test(code)

    ) {

        throw new Error(
            "Codigo de autenticacao invalido para email."
        );
    }

    return [
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:26px 0;">',
        '<tr>',
        '<td align="center" bgcolor="' + colors.lightBlue + '" style="padding:25px 12px;border:1px solid ' + colors.border + ';border-radius:12px;">',

        '<p style="margin:0 0 15px;font-size:11px;font-weight:700;letter-spacing:1px;color:' + colors.muted + ';">',
        escapeHtml(template.codeLabel),
        '</p>',

        '<div style="font-family:Poppins,Arial,Helvetica,sans-serif;font-size:36px;font-weight:700;line-height:1.5;letter-spacing:7px;color:' + colors.redDark + ';">' + escapeHtml(code) + '</div>',

        '<table role="presentation" cellpadding="0" cellspacing="0" style="margin:15px auto 0;">',
        '<tr>',
        '<td bgcolor="' + colors.white + '" style="padding:7px 12px;border:1px solid ' + colors.border + ';border-radius:20px;font-size:12px;color:' + colors.muted + ';">',

        'Válido por <strong style="color:' + colors.text + ';">5 minutos</strong>',

        '</td>',
        '</tr>',
        '</table>',

        '</td>',
        '</tr>',
        '</table>'
    ].join("");
}

// =====================================
// AVISO DE SEGURANCA
// =====================================

function renderSecurity(template) {

    return [
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:24px;">',

        '<tr>',

        '<td bgcolor="' + colors.warningBackground + '" style="padding:18px;border-left:3px solid ' + colors.red + ';border-radius:8px;">',

        '<p style="margin:0 0 8px;font-size:13px;font-weight:700;color:' + colors.redDark + ';">',

        'Atenção à sua segurança',

        '</p>',

        '<p style="margin:0;font-size:13px;line-height:1.75;color:' + colors.warningText + ';">',

        escapeHtml(template.security),

        '</p>',

        template.hasCode

            ? '<p style="margin:10px 0 0;font-size:12px;font-weight:600;line-height:1.7;color:' +

                colors.warningText +

                ';">Não compartilhe seu código com ninguém.</p>'

            : "",

        '</td>',

        '</tr>',

        '</table>'
    ].join("");
}

// =====================================
// TEMPLATE PRINCIPAL
// =====================================

function renderHtml(template, code) {

    return [

        '<!DOCTYPE html>',

        '<html lang="pt-BR">',

        '<head>',

        '<meta charset="UTF-8">',

        '<meta name="viewport" content="width=device-width,initial-scale=1">',

        '<meta name="color-scheme" content="light">',

        '<meta name="supported-color-schemes" content="light">',

        '<title>' + escapeHtml(template.subject) + '</title>',

        '</head>',

        '<body style="margin:0;padding:0;background:' +

            colors.background +

            ';font-family:Poppins,Arial,Helvetica,sans-serif;color:' +

            colors.text +

            ';-webkit-text-size-adjust:100%;">',

        // PREHEADER

        '<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">',

        escapeHtml(template.introduction),

        '</div>',

        // FUNDO EXTERNO

        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="' +

            colors.background +

            '">',

        '<tr>',

        '<td align="center" style="padding:32px 12px;">',

        '<!--[if mso]>',

        '<table role="presentation" width="540"><tr><td>',

        '<![endif]-->',

        // CARTAO PRINCIPAL

        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="' +

            colors.white +

            '" style="max-width:540px;border:1px solid ' +

            colors.border +

            ';border-radius:16px;box-shadow:0 8px 28px rgba(25,21,45,0.05);">',

        // FAIXA VERMELHA SUPERIOR

        '<tr>',

        '<td bgcolor="' +

            colors.red +

            '" style="height:5px;font-size:0;line-height:5px;border-radius:16px 16px 0 0;">&nbsp;</td>',

        '</tr>',

        // CABECALHO COM LOGO ORIGINAL

        '<tr>',

        '<td align="center" style="padding:27px 24px 25px;border-bottom:1px solid ' +

            colors.border +

            ';">',

        '<img src="cid:' +

            LOGO_ID +

            '" width="150" alt="Eskimó Campinho" style="display:block;width:150px;max-width:100%;height:auto;border:0;">',

        '<p style="margin:15px 0 0;font-size:11px;font-weight:600;letter-spacing:1.5px;color:' +

            colors.muted +

            ';">',

        'SUA CONTA • ESKIMÓ CAMPINHO',

        '</p>',

        '</td>',

        '</tr>',

        // CONTEUDO

        '<tr>',

        '<td style="padding:30px 24px 32px;">',

        // IDENTIFICACAO DA FINALIDADE

        '<table role="presentation" cellpadding="0" cellspacing="0" style="margin-bottom:16px;">',

        '<tr>',

        '<td bgcolor="' +

            colors.softRed +

            '" style="padding:8px 11px;border-radius:8px;font-size:10px;font-weight:700;letter-spacing:0.8px;color:' +

            colors.redDark +

            ';">',

        escapeHtml(template.badge),

        '</td>',

        '</tr>',

        '</table>',

        // TITULO

        '<h1 style="margin:0 0 15px;font-size:26px;font-weight:700;line-height:1.35;color:' +

            colors.text +

            ';">',

        escapeHtml(template.title),

        '</h1>',

        // DESCRICAO

        '<p style="margin:0 0 12px;font-size:14px;line-height:1.8;color:' +

            colors.muted +

            ';">',

        escapeHtml(template.introduction),

        '</p>',

        '<p style="margin:0;font-size:14px;line-height:1.8;color:' +

            colors.text +

            ';">',

        escapeHtml(template.instruction),

        '</p>',

        renderCode(template, code),

        renderSecurity(template),

        '<p style="margin:27px 0 0;font-size:14px;line-height:1.7;color:' +

            colors.muted +

            ';">',

        'Um abraço,<br>',

        '<strong style="color:' +

            colors.text +

            ';">Equipe Eskimó Campinho</strong>',

        '</p>',

        '</td>',

        '</tr>',

        // RODAPE

        '<tr>',

        '<td bgcolor="' +

            colors.lightBlue +

            '" align="center" style="padding:22px 18px;border-top:1px solid ' +

            colors.border +

            ';border-radius:0 0 16px 16px;">',

        '<p style="margin:0 0 8px;font-size:13px;font-weight:700;color:' +

            colors.redDark +

            ';">',

        'Eskimó Campinho — Rio de Janeiro, RJ',

        '</p>',

        '<p style="margin:0;font-size:11px;line-height:1.8;color:' +

            colors.muted +

            ';">',

        'Este e-mail automático está relacionado à sua conta na Eskimó Campinho.',

        '<br>Não é necessário responder a esta mensagem.',

        '</p>',

        '</td>',

        '</tr>',

        '</table>',

        '<!--[if mso]>',

        '</td></tr></table>',

        '<![endif]-->',

        '</td>',

        '</tr>',

        '</table>',

        '</body>',

        '</html>'

    ].join("\n");
}

// =====================================
// TEXTO SIMPLES ALTERNATIVO
// =====================================

function renderText(template, code) {

    return [

        template.title,

        "",

        template.introduction,

        "",

        template.instruction,

        "",

        ...(template.hasCode

            ? [

                template.codeLabel + ": " + code,

                "",

                "Este código é válido por 5 minutos.",

                "Não compartilhe seu código com ninguém.",

                ""
            ]

            : []),

        template.security,

        "",

        "Um abraço,",

        "Equipe Eskimó Campinho",

        "",

        "Mensagem automática de segurança da sua conta na Eskimó Campinho."

    ].join("\n");
}

// =====================================
// CONSTRUIR EMAIL
// =====================================

function buildAuthEmail(kind, code) {

    if (

        !Object.hasOwn(templates, kind)

    ) {

        throw new Error(

            "Tipo de email de autenticacao desconhecido."
        );
    }

    const template = templates[kind];

    if (template.hasCode) {

        if (

            typeof code !== "string" ||

            !/^\d{6}$/.test(code)

        ) {

            throw new Error(

                "Codigo de autenticacao invalido."
            );
        }
    }

    return {

        subject: template.subject,

        html: renderHtml(template, code),

        text: renderText(template, code),

        attachments: [

            {

                filename: "eskimo-logo.png",

                content: fs.readFileSync(logoPath)
                    .toString("base64"),

                contentType: "image/png",

                contentId: LOGO_ID
            }
        ]
    };
}

// =====================================
// INTEGRACAO COM O RESEND
// =====================================

async function sendAuthEmail(

    resend,

    kind,

    code,

    originalMessage

) {

    const message = buildAuthEmail(kind, code);

    if (

        originalMessage.subject !== message.subject

    ) {

        throw new Error(

            "Assunto do email diferente do esperado."
        );
    }

    // Preservar remetente, destinatario
    // e demais opcoes do envio existente.

    return resend.emails.send({

        ...originalMessage,

        subject: message.subject,

        html: message.html,

        text: message.text,

        attachments: [

            ...(originalMessage.attachments || []),

            ...message.attachments
        ]
    });
}

module.exports = {

    buildAuthEmail,

    sendAuthEmail
};

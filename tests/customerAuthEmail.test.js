"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {

    buildAuthEmail,

    sendAuthEmail

} = require("../utils/customerAuthEmail");

const kinds = [

    ["registration", "Confirme seu cadastro - Eskimó Campinho"],

    ["login", "Seu código de acesso - Eskimó Campinho"],

    ["reset", "Recuperação de senha - Eskimó Campinho"],

    ["passwordChanged", "Sua senha foi alterada - Eskimó Campinho"]
];

for (const [kind, subject] of kinds) {

    test("Email HTML padronizado: " + kind, () => {

        const email = buildAuthEmail(

            kind,

            kind === "passwordChanged"

                ? null

                : "012345"
        );

        assert.equal(email.subject, subject);

        assert.match(email.html, /<!DOCTYPE html>/);

        assert.match(email.html, /lang="pt-BR"/);

        assert.match(email.html, /max-width:540px/);

        assert.match(email.html, /role="presentation"/);

        assert.match(email.html, /style="/);

        assert.match(email.html, /cid:eskimo-brand-logo/);

        assert.match(email.text, /Equipe Eskimó/);

        assert.equal(email.attachments.length, 1);

        assert.equal(

            email.attachments[0].contentId,

            "eskimo-brand-logo"
        );

        assert.ok(

            Buffer.from(

                email.attachments[0].content,

                "base64"

            ).length > 100
        );
    });
}

test("Codigo preserva zero inicial", () => {

    const email = buildAuthEmail(

        "registration",

        "012345"
    );

    assert.match(email.html, />012345<\/div>/);

    assert.match(email.text, /012345/);
});

test("Codigo de login aparece corretamente", () => {

    const email = buildAuthEmail(

        "login",

        "135790"
    );

    assert.match(email.html, />135790<\/div>/);

    assert.match(email.text, /135790/);
});

test("Codigo de recuperacao aparece corretamente", () => {

    const email = buildAuthEmail(

        "reset",

        "246801"
    );

    assert.match(email.html, />246801<\/div>/);

    assert.match(email.text, /246801/);
});

test("Email informa validade de cinco minutos", () => {

    for (const kind of [

        "registration",

        "login",

        "reset"

    ]) {

        const email = buildAuthEmail(kind, "012345");

        assert.match(email.html, /5 minutos/);

        assert.match(email.text, /5 minutos/);
    }
});

test("Email possui aviso de seguranca", () => {

    const email = buildAuthEmail(

        "registration",

        "012345"
    );

    assert.match(

        email.html,

        /Não compartilhe seu código/
    );
});

test("Notificacao de senha alterada nao exige codigo", () => {

    const email = buildAuthEmail(

        "passwordChanged",

        null
    );

    assert.match(

        email.html,

        /Alteração concluída/
    );

    assert.doesNotMatch(

        email.html,

        /SEU CÓDIGO/
    );

    assert.doesNotMatch(

        email.text,

        /5 minutos/
    );
});

test("Codigo invalido rejeitado", () => {

    for (const code of [

        undefined,

        123456,

        "12345",

        "1234567",

        "<script>",

        "ABCDEF"

    ]) {

        assert.throws(

            () => buildAuthEmail("login", code)
        );
    }
});

test("Template desconhecido rejeitado", () => {

    assert.throws(

        () => buildAuthEmail("unknown", "012345")
    );
});

test("Email nao depende de CSS externo ou JavaScript", () => {

    const email = buildAuthEmail(

        "registration",

        "012345"
    );

    assert.doesNotMatch(

        email.html,

        /<script|<link|<iframe|<form/i
    );
});

test("Logo incorporada corresponde a PNG", () => {

    const email = buildAuthEmail(

        "login",

        "012345"
    );

    const logo = Buffer.from(

        email.attachments[0].content,

        "base64"
    );

    assert.equal(

        logo.subarray(0, 8).toString("hex"),

        "89504e470d0a1a0a"
    );
});

test("Integracao preserva remetente e destinatario", async () => {

    let sent;

    const resend = {

        emails: {

            async send(message) {

                sent = message;

                return {

                    data: { id: "teste" },

                    error: null
                };
            }
        }
    };

    const original = {

        from: "Eskimó <approval@example.test>",

        to: "cliente@example.test",

        subject: "Seu código de acesso - Eskimó Campinho",

        text: "Modelo anterior",

        html: "<p>Modelo anterior</p>"
    };

    const result = await sendAuthEmail(

        resend,

        "login",

        "012345",

        original
    );

    assert.equal(sent.from, original.from);

    assert.equal(sent.to, original.to);

    assert.equal(sent.subject, original.subject);

    assert.match(sent.html, /012345/);

    assert.match(sent.text, /012345/);

    assert.equal(sent.attachments.length, 1);

    assert.equal(result.data.id, "teste");

    assert.equal(original.text, "Modelo anterior");
});

test("Assunto divergente impede envio", async () => {

    let called = false;

    const resend = {

        emails: {

            async send() {

                called = true;
            }
        }
    };

    await assert.rejects(

        () => sendAuthEmail(

            resend,

            "login",

            "012345",

            {

                subject: "Assunto incorreto"
            }
        )
    );

    assert.equal(called, false);
});

test("Falha do Resend continua sendo retornada", async () => {

    const originalResponse = {

        data: null,

        error: {

            message: "Falha simulada"
        }
    };

    const resend = {

        emails: {

            async send() {

                return originalResponse;
            }
        }
    };

    const result = await sendAuthEmail(

        resend,

        "login",

        "012345",

        {

            subject: "Seu código de acesso - Eskimó Campinho"
        }
    );

    assert.equal(result, originalResponse);
});

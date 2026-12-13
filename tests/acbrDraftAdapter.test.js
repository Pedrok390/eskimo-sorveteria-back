"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {

    createDraftAdapter

} = require("../services/fiscal/acbrDraftAdapter");

function fixture(changes = {}) {

    const accessKey = "1".repeat(44);

    return {

        environment: "homologation",

        documentModel: 65,

        signed: false,

        authorized: false,

        schemaValidated: false,

        emissionEnabled: false,

        accessKey,

        xml:

            '<NFe><infNFe Id="NFe' +

            accessKey +

            '"><ide><tpAmb>2</tpAmb>' +

            '<mod>65</mod></ide>' +

            '</infNFe></NFe>',

        ...changes
    };
}

function native(changes = {}) {

    const calls = [];

    const acbr = {

        getHandle() {

            return "fake-handle";
        },

        LIB_LimparLista(handle) {

            calls.push(["clear", handle]);

            return 0;
        },

        LIB_CarregarXML(handle, xml) {

            calls.push(["load", handle, xml]);

            return 0;
        },

        LIB_GravarXml() {

            return 0;
        },

        ...changes
    };

    return { acbr, calls };
}

test("Interface nativa incompleta rejeitada", () => {

    assert.throws(

        () => createDraftAdapter({}),

        { code: "NFCE_NATIVE_INTERFACE_INVALID" }
    );
});

test("Lista limpa antes de carregar XML", () => {

    const { acbr, calls } = native();

    const adapter = createDraftAdapter(acbr);

    const draft = fixture();

    adapter.load(draft);

    assert.deepEqual(calls, [

        ["clear", "fake-handle"],

        ["load", "fake-handle", draft.xml]
    ]);
});

test("Producao bloqueada antes da biblioteca", () => {

    const { acbr, calls } = native();

    assert.throws(

        () => createDraftAdapter(acbr).load(

            fixture({
                environment: "production"
            })
        ),

        { code: "NFCE_NATIVE_DRAFT_INVALID" }
    );

    assert.equal(calls.length, 0);
});

test("Documento autorizado nao aceito como rascunho", () => {

    const { acbr } = native();

    assert.throws(

        () => createDraftAdapter(acbr).load(

            fixture({ authorized: true })
        ),

        { code: "NFCE_NATIVE_DRAFT_INVALID" }
    );
});

test("Documento assinado rejeitado", () => {

    const { acbr } = native();

    assert.throws(

        () => createDraftAdapter(acbr).load(

            fixture({ signed: true })
        ),

        { code: "NFCE_NATIVE_DRAFT_INVALID" }
    );
});

test("Emissao habilitada bloqueada", () => {

    const { acbr } = native();

    assert.throws(

        () => createDraftAdapter(acbr).load(

            fixture({ emissionEnabled: true })
        ),

        { code: "NFCE_NATIVE_DRAFT_INVALID" }
    );
});

test("Modelo diferente de NFC-e bloqueado", () => {

    const { acbr } = native();

    assert.throws(

        () => createDraftAdapter(acbr).load(

            fixture({ documentModel: 55 })
        ),

        { code: "NFCE_NATIVE_DRAFT_INVALID" }
    );
});

test("Falha de limpeza impede carregamento", () => {

    const { acbr, calls } = native({

        LIB_LimparLista() {

            return -10;
        }
    });

    assert.throws(

        () => createDraftAdapter(acbr).load(

            fixture()
        ),

        { code: "NFCE_NATIVE_CLEAR_FAILED" }
    );

    assert.equal(calls.length, 0);
});

test("Falha de carregamento controlada", () => {

    const { acbr } = native({

        LIB_CarregarXML() {

            return -10;
        }
    });

    assert.throws(

        () => createDraftAdapter(acbr).load(

            fixture()
        ),

        { code: "NFCE_NATIVE_LOAD_FAILED" }
    );
});

test("DTD e entidades externas bloqueadas", () => {

    const { acbr } = native();

    const draft = fixture();

    draft.xml =
        '<!DOCTYPE NFe SYSTEM "external.dtd">' +
        draft.xml;

    assert.throws(

        () => createDraftAdapter(acbr).load(draft),

        { code: "NFCE_NATIVE_DRAFT_INVALID" }
    );
});

test("XML acima do limite rejeitado", () => {

    const { acbr } = native();

    const draft = fixture();

    draft.xml += " ".repeat(262145);

    assert.throws(

        () => createDraftAdapter(acbr).load(draft),

        { code: "NFCE_NATIVE_DRAFT_INVALID" }
    );
});

test("Exportacao com caminho relativo bloqueada", () => {

    const { acbr } = native();

    assert.throws(

        () => createDraftAdapter(acbr)
            .exportDraft("relative-directory"),

        { code: "NFCE_NATIVE_DIRECTORY_INVALID" }
    );
});

test("Adaptador nao disponibiliza transmissao", () => {

    const { acbr } = native();

    const adapter =
        createDraftAdapter(acbr);

    assert.deepEqual(

        Object.keys(adapter).sort(),

        ["clear", "exportDraft", "load"]
    );

    assert.equal(adapter.enviar, undefined);

    assert.equal(adapter.assinar, undefined);
});

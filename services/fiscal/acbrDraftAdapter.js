"use strict";

const fs = require("node:fs");
const path = require("node:path");

// =====================================
// ERROS CONTROLADOS
// =====================================

function fail(code) {

    throw Object.assign(
        new Error(code),
        { code }
    );
}

function execute(operation, code) {

    try {

        if (operation() !== 0) {

            fail(code);
        }

    } catch {

        fail(code);
    }
}

// =====================================
// ADAPTADOR DO RASCUNHO NFC-E
// =====================================

function createDraftAdapter(acbr) {

    const requiredMethods = [

        "getHandle",

        "LIB_LimparLista",

        "LIB_CarregarXML",

        "LIB_GravarXml"

    ];

    if (

        !acbr ||

        requiredMethods.some(method =>

            typeof acbr[method] !== "function"
        )

    ) {

        fail("NFCE_NATIVE_INTERFACE_INVALID");
    }

    function clear() {

        execute(

            () => acbr.LIB_LimparLista(

                acbr.getHandle()
            ),

            "NFCE_NATIVE_CLEAR_FAILED"
        );
    }

    function load(draft) {

        if (

            !draft ||

            draft.environment !== "homologation" ||

            draft.documentModel !== 65 ||

            draft.signed !== false ||

            draft.authorized !== false ||

            draft.schemaValidated !== false ||

            draft.emissionEnabled !== false ||

            typeof draft.xml !== "string" ||

            Buffer.byteLength(
                draft.xml,
                "utf8"
            ) > 262144 ||

            !/^\d{44}$/.test(draft.accessKey) ||

            !draft.xml.includes(
                'Id="NFe' + draft.accessKey + '"'
            ) ||

            !draft.xml.includes("<tpAmb>2</tpAmb>") ||

            !draft.xml.includes("<mod>65</mod>") ||

            /<!DOCTYPE|<!ENTITY|<(?:\w+:)?(?:Signature|protNFe|nfeProc)\b/i
                .test(draft.xml)

        ) {

            fail("NFCE_NATIVE_DRAFT_INVALID");
        }

        clear();

        execute(

            () => acbr.LIB_CarregarXML(

                acbr.getHandle(),

                draft.xml
            ),

            "NFCE_NATIVE_LOAD_FAILED"
        );
    }

    function exportDraft(directory) {

        if (

            typeof directory !== "string" ||

            !path.isAbsolute(directory) ||

            path.resolve(directory) !==
                path.resolve(process.cwd())

        ) {

            fail("NFCE_NATIVE_DIRECTORY_INVALID");
        }

        const name = "nfce-draft.xml";

        const filename = path.join(

            directory,

            name
        );

        if (fs.existsSync(filename)) {

            fail("NFCE_NATIVE_OUTPUT_EXISTS");
        }

        try {

            execute(

                () => acbr.LIB_GravarXml(

                    acbr.getHandle(),

                    0,

                    name,

                    directory + path.sep
                ),

                "NFCE_NATIVE_EXPORT_FAILED"
            );

            const stats =
                fs.lstatSync(filename);

            if (

                !stats.isFile() ||

                stats.isSymbolicLink() ||

                stats.size === 0 ||

                stats.size > 262144

            ) {

                fail("NFCE_NATIVE_OUTPUT_INVALID");
            }

            const xml =
                fs.readFileSync(

                    filename,

                    "utf8"
                );

            return xml;

        } finally {

            fs.rmSync(filename, {

                force: true
            });
        }
    }

    return Object.freeze({

        clear,

        load,

        exportDraft
    });
}

module.exports = {

    createDraftAdapter
};

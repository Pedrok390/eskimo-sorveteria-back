"use strict";

const fs = require("node:fs");
const path = require("node:path");

// =====================================
// CONFIGURACOES FIXAS DE HOMOLOGACAO
// =====================================

const HOMOLOGATION = Object.freeze({

    environment: "homologation",

    state: "RJ",

    stateCode: 33,

    documentModel: 65,

    documentVersion: "4.00",

    qrCodeVersion: 3,

    timeout: 30000,

    emissionEnabled: false
});

// =====================================
// SCHEMAS NECESSARIOS
// =====================================

const REQUIRED_SCHEMAS = Object.freeze([

    "consStatServ_v4.00.xsd",

    "retConsStatServ_v4.00.xsd",

    "leiauteNFe_v4.00.xsd",

    "nfe_v4.00.xsd"
]);

// =====================================
// ERROS CONTROLADOS
// =====================================

function fail(code) {

    throw Object.assign(

        new Error(code),

        { code }
    );
}

// =====================================
// LOCALIZAR DEPENDENCIAS
// =====================================

function getAcbrPaths(root) {

    if (
        typeof root !== "string" ||
        !path.isAbsolute(root)
    ) {

        fail("ACBR_ROOT_INVALID");
    }

    const libraryDirectory = path.join(

        root, "Windows", "MT", "Cdecl"
    );

    return {

        root,

        libraryDirectory,

        libraryPath: path.join(

            libraryDirectory,
            "ACBrNFe64.dll"
        ),

        schemaDirectory: path.join(

            root, "dep", "Schemas", "NFe"
        ),

        dependencies: [

            libraryDirectory,

            path.join(

                root, "dep", "LibXml2", "x64"
            ),

            path.join(

                root, "dep", "OpenSSL", "x64"
            )
        ]
    };
}

// =====================================
// VALIDAR ARQUIVOS
// =====================================

function validFile(filename) {

    try {

        const stats = fs.statSync(filename);

        return stats.isFile() &&
            stats.size > 0;

    } catch {

        return false;
    }
}

function validDirectory(directory) {

    try {

        return fs.statSync(directory)
            .isDirectory();

    } catch {

        return false;
    }
}

// =====================================
// VALIDAR INSTALACAO
// =====================================

function validateAcbrInstallation(paths) {

    if (!validFile(paths.libraryPath)) {

        fail("ACBR_LIBRARY_NOT_FOUND");
    }

    for (const directory of paths.dependencies) {

        if (!validDirectory(directory)) {

            fail("ACBR_DEPENDENCY_NOT_FOUND");
        }
    }

    for (const filename of REQUIRED_SCHEMAS) {

        if (!validFile(

            path.join(
                paths.schemaDirectory,
                filename
            )

        )) {

            fail("ACBR_SCHEMA_NOT_FOUND");
        }
    }

    return true;
}

// =====================================
// CONFIGURACOES FISCAIS
// =====================================

function getHomologationConfiguration(
    schemaDirectory
) {

    if (
        typeof schemaDirectory !== "string" ||
        !path.isAbsolute(schemaDirectory)
    ) {

        fail("ACBR_SCHEMA_PATH_INVALID");
    }

    return [

        ["Principal", "LogNivel", "0"],
        ["Principal", "TipoResposta", "0"],

        ["DFe", "UF", "RJ"],
        ["DFe", "SSLCryptLib", "1"],
        ["DFe", "SSLHttpLib", "3"],
        ["DFe", "SSLXmlSignLib", "4"],
        ["DFe", "VerificarValidade", "1"],

        ["NFe", "Ambiente", "1"],
        ["NFe", "ModeloDF", "1"],
        ["NFe", "VersaoDF", "3"],
        ["NFe", "FormaEmissao", "0"],
        ["NFe", "SSLType", "5"],

        ["NFe", "VersaoQRCode", "3"],
        ["NFe", "CSC", ""],
        ["NFe", "IdCSC", ""],

        ["NFe", "Visualizar", "0"],
        ["NFe", "SalvarGer", "0"],
        ["NFe", "SalvarWS", "0"],
        ["NFe", "SalvarArq", "0"],

        ["NFe", "Timeout", "30000"],

        [
            "NFe",
            "PathSchemas",
            schemaDirectory + path.sep
        ]
    ];
}

// =====================================
// APLICAR CONFIGURACOES
// =====================================

function applyHomologationConfiguration(
    acbr,
    schemaDirectory
) {

    const configuration =
        getHomologationConfiguration(
            schemaDirectory
        );

    for (const [

        section,
        key,
        value

    ] of configuration) {

        try {

            const result =
                acbr.configGravarValor(
                    section,
                    key,
                    value
                );

            if (result !== 0) {

                fail("ACBR_CONFIGURATION_FAILED");
            }

        } catch {

            fail("ACBR_CONFIGURATION_FAILED");
        }
    }

    // =====================================
    // CONFERIR CONFIGURACOES CRITICAS
    // =====================================

    const required = [

        ["Principal", "LogNivel", "0"],
        ["Principal", "TipoResposta", "0"],

        ["DFe", "UF", "RJ"],
        ["DFe", "SSLCryptLib", "1"],
        ["DFe", "SSLHttpLib", "3"],
        ["DFe", "SSLXmlSignLib", "4"],

        ["NFe", "Ambiente", "1"],
        ["NFe", "ModeloDF", "1"],
        ["NFe", "VersaoDF", "3"],
        ["NFe", "FormaEmissao", "0"],
        ["NFe", "SSLType", "5"],
        ["NFe", "VersaoQRCode", "3"],

        ["NFe", "CSC", ""],

        ["NFe", "SalvarGer", "0"],
        ["NFe", "SalvarWS", "0"],
        ["NFe", "SalvarArq", "0"]
    ];

    function read(section, key) {

        try {

            const value =
                acbr.configLerValor(
                    section,
                    key
                );

            if (typeof value !== "string") {

                fail("ACBR_CONFIGURATION_MISMATCH");
            }

            return value.trim();

        } catch {

            fail("ACBR_CONFIGURATION_MISMATCH");
        }
    }

    for (const [

        section,
        key,
        expected

    ] of required) {

        if (read(section, key) !== expected) {

            fail("ACBR_CONFIGURATION_MISMATCH");
        }
    }

    const idCsc = read("NFe", "IdCSC");

    if (
        idCsc !== "" &&
        !/^0+$/.test(idCsc)
    ) {

        fail("ACBR_CSC_NOT_EMPTY");
    }

    const configuredSchemas =
        read("NFe", "PathSchemas");

    if (

        !path.isAbsolute(configuredSchemas) ||

        path.resolve(configuredSchemas) !==
        path.resolve(schemaDirectory)

    ) {

        fail("ACBR_SCHEMA_PATH_MISMATCH");
    }

    return true;
}

module.exports = {

    HOMOLOGATION,

    REQUIRED_SCHEMAS,

    getAcbrPaths,

    validateAcbrInstallation,

    getHomologationConfiguration,

    applyHomologationConfiguration
};

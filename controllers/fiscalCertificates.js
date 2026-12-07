const FiscalCertificate = require(
    "../models/fiscalCertificates"
);

const FiscalSettings = require(
    "../models/fiscalSettings"
);

const {
    prepareCertificate
} = require("../utils/fiscalCertificateVault");

// =====================================
// CONFIGURAÇÕES
// =====================================

const ENVIRONMENT = "homologation";

const MAX_PFX_SIZE = 64 * 1024;

const MAX_BASE64_LENGTH =
    Math.ceil(MAX_PFX_SIZE / 3) * 4;

const ALLOWED_FIELDS = [
    "pfxBase64",
    "password",
    "expectedRevision"
];

const PUBLIC_FIELDS =
    "store environment certificateType " +
    "metadata status createdAt updatedAt __v";

let indexPromise = null;

// =====================================
// TRATAMENTO DE ERROS
// =====================================

function fail(message, statusCode = 400) {
    throw Object.assign(
        new Error(message),
        { statusCode }
    );
}

function handleError(error, res) {
    if (error.statusCode) {
        return res.status(error.statusCode).json({
            message: error.message
        });
    }

    if (error.code === 11000) {
        return res.status(409).json({
            message:
                "Já existe um certificado cadastrado. " +
                "Atualize as informações antes de substituí-lo."
        });
    }

    // Nunca registrar o conteúdo do arquivo,
    // a senha ou o corpo da requisição.

    console.error(
        "[FISCAL] Falha no cadastro do certificado:",
        error.name,
        error.code || ""
    );

    return res.status(503).json({
        message:
            "Não foi possível concluir a operação fiscal. " +
            "Consulte novamente a situação do certificado."
    });
}

// =====================================
// GARANTIR ÍNDICE ÚNICO
// =====================================

function ensureIndexes() {
    if (!indexPromise) {
        indexPromise = FiscalCertificate
            .createIndexes()
            .catch(error => {
                indexPromise = null;
                throw error;
            });
    }

    return indexPromise;
}

// =====================================
// VALIDAR REQUISIÇÃO
// =====================================

function normalizeInput(body) {
    if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body)
    ) {
        fail("Dados do certificado inválidos.");
    }

    const unknownFields = Object.keys(body)
        .filter(field =>
            !ALLOWED_FIELDS.includes(field)
        );

    if (unknownFields.length) {
        fail(
            "A requisição contém campos não permitidos."
        );
    }

    const {
        pfxBase64,
        password,
        expectedRevision
    } = body;

    if (
        expectedRevision !== null &&
        (
            !Number.isSafeInteger(expectedRevision) ||
            expectedRevision < 0 ||
            expectedRevision >= Number.MAX_SAFE_INTEGER
        )
    ) {
        fail("Versão do cadastro inválida.");
    }

    if (
        typeof password !== "string" ||
        !password.length ||
        password.includes("\0") ||
        Buffer.byteLength(password, "utf8") > 256
    ) {
        fail("Senha do certificado inválida.");
    }

    if (
        typeof pfxBase64 !== "string" ||
        !pfxBase64.length ||
        pfxBase64.length > MAX_BASE64_LENGTH ||
        pfxBase64.length % 4 !== 0 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(pfxBase64)
    ) {
        fail("Arquivo de certificado inválido.");
    }

    const pfx = Buffer.from(
        pfxBase64,
        "base64"
    );

    if (
        pfx.length === 0 ||
        pfx.length > MAX_PFX_SIZE ||
        pfx.toString("base64") !== pfxBase64
    ) {
        pfx.fill(0);

        fail("Arquivo de certificado inválido.");
    }

    return {
        pfx,
        password,
        expectedRevision
    };
}

// =====================================
// SERIALIZAR CERTIFICADO
// =====================================

function serializeCertificate(store, record) {
    const metadata = record?.metadata;

    return {
        storeId: String(store._id),

        storeName: store.name,

        configured: Boolean(record),

        certificateType: "A1",

        environment: ENVIRONMENT,

        status: record?.status || "not_configured",

        revision: record?.__v ?? null,

        metadata: metadata
            ? {
                subject: metadata.subject,

                issuer: metadata.issuer,

                serialNumber:
                    metadata.serialNumber,

                fingerprint256:
                    metadata.fingerprint256,

                validFrom:
                    metadata.validFrom,

                validTo:
                    metadata.validTo
            }
            : null,

        expired: metadata
            ? new Date(metadata.validTo).getTime() <= Date.now()
            : false,

        registrationVerified: false,

        usableForEmission: false,

        emissionEnabled: false,

        createdAt:
            record?.createdAt || null,

        updatedAt:
            record?.updatedAt || null
    };
}

// =====================================
// CONSULTAR CERTIFICADO
// =====================================

async function getFiscalCertificate(req, res) {
    res.set("Cache-Control", "no-store");

    try {
        const record =
            await FiscalCertificate.findOne({
                store: req.store._id,

                environment: ENVIRONMENT
            })
                .select(PUBLIC_FIELDS)
                .lean();

        return res.status(200).json({
            certificate: serializeCertificate(
                req.store,
                record
            )
        });

    } catch (error) {
        return handleError(error, res);
    }
}

// =====================================
// CADASTRAR OU SUBSTITUIR CERTIFICADO
// =====================================

async function saveFiscalCertificate(req, res) {
    res.set("Cache-Control", "no-store");

    let input = null;

    try {
        input = normalizeInput(req.body);

        // Remover as referências do corpo
        // da requisição assim que possível.

        delete req.body.pfxBase64;
        delete req.body.password;

        const storeId = req.store._id;

        const employeeId =
            req.currentUser._id;

        // =====================================
        // VALIDAR CADASTRO FISCAL
        // =====================================

        const issuer =
            await FiscalSettings.findOne({
                store: storeId
            })
                .select("_id")
                .lean();

        if (!issuer) {
            fail(
                "Cadastre os dados fiscais da unidade primeiro.",
                409
            );
        }

        await ensureIndexes();

        // =====================================
        // CONFERIR VERSÃO ATUAL
        // =====================================

        const existing =
            await FiscalCertificate.findOne({
                store: storeId,

                environment: ENVIRONMENT
            })
                .select("_id __v")
                .lean();

        if (
            input.expectedRevision === null &&
            existing
        ) {
            fail(
                "Já existe um certificado cadastrado. " +
                "Atualize as informações.",
                409
            );
        }

        if (
            input.expectedRevision !== null &&
            (
                !existing ||
                existing.__v !== input.expectedRevision
            )
        ) {
            fail(
                "O certificado foi alterado por outra operação. " +
                "Atualize as informações.",
                409
            );
        }

        // =====================================
        // VALIDAR E CRIPTOGRAFAR
        // =====================================

        const prepared = prepareCertificate({
            storeId,

            pfx: input.pfx,

            password: input.password
        });

        // O certificado permanece pendente
        // de verificação fiscal e de titularidade.

        let record;

        // =====================================
        // PRIMEIRO CADASTRO
        // =====================================

        if (input.expectedRevision === null) {
            record = await FiscalCertificate.create({
                store: storeId,

                ...prepared,

                createdBy: employeeId,

                updatedBy: employeeId
            });

        } else {

            // =====================================
            // SUBSTITUIR CERTIFICADO
            // =====================================

            record =
                await FiscalCertificate.findOneAndUpdate(
                    {
                        _id: existing._id,

                        store: storeId,

                        environment: ENVIRONMENT,

                        __v: input.expectedRevision
                    },

                    {
                        $set: {
                            ...prepared,

                            updatedBy: employeeId
                        },

                        $inc: {
                            __v: 1
                        }
                    },

                    {
                        new: true,

                        runValidators: true
                    }
                ).select(PUBLIC_FIELDS);

            if (!record) {
                fail(
                    "O certificado foi alterado por outra operação.",
                    409
                );
            }
        }

        // =====================================
        // RETORNAR APENAS DADOS PERMITIDOS
        // =====================================

        return res.status(
            input.expectedRevision === null
                ? 201
                : 200
        ).json({
            message:
                "Certificado cadastrado. " +
                "Aguardando verificação fiscal.",

            certificate: serializeCertificate(
                req.store,
                record
            )
        });

    } catch (error) {

        return handleError(error, res);

    } finally {

        // Limpar o buffer original do arquivo.

        input?.pfx?.fill(0);

        if (input) {
            input.password = null;
        }

        if (req.body && typeof req.body === "object") {
            delete req.body.pfxBase64;
            delete req.body.password;
        }
    }
}

// =====================================
// EXPORTAR CONTROLLERS
// =====================================

module.exports = {
    getFiscalCertificate,
    saveFiscalCertificate
};
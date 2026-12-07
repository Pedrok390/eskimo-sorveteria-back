
const FiscalSettings = require(
    "../models/fiscalSettings"
);

const {
    normalizeCnpj,
    isValidCnpj
} = require("../utils/validateCnpj");

// =====================================
// CAMPOS PERMITIDOS
// =====================================

const ALLOWED_FIELDS = [
    "legalName",
    "tradeName",
    "cnpj",
    "stateRegistration",
    "taxRegime",
    "address"
];

const ADDRESS_FIELDS = [
    "street",
    "number",
    "complement",
    "neighborhood",
    "city",
    "cityCode",
    "state",
    "zipCode"
];

// =====================================
// TRATAMENTO DE ERROS
// =====================================

function fail(message, statusCode = 400) {
    const error = new Error(message);

    error.statusCode = statusCode;

    throw error;
}

function handleError(error, res, next) {
    if (error.statusCode) {
        return res.status(error.statusCode).json({
            message: error.message
        });
    }

    if (error.code === 11000) {
        return res.status(409).json({
            message:
                "O cadastro fiscal foi criado por outra operação. " +
                "Atualize os dados e tente novamente."
        });
    }

    if (
        error.name === "ValidationError" ||
        error.name === "CastError" ||
        error.name === "StrictModeError"
    ) {
        return res.status(400).json({
            message:
                "Os dados fiscais informados são inválidos."
        });
    }

    return next(error);
}

// =====================================
// VALIDAR OBJETOS
// =====================================

function validateObject(
    input,
    allowedFields,
    label
) {
    if (
        !input ||
        typeof input !== "object" ||
        Array.isArray(input)
    ) {
        fail(`${label} inválido.`);
    }

    const unknownFields = Object.keys(input)
        .filter(field =>
            !allowedFields.includes(field)
        );

    if (unknownFields.length > 0) {
        fail(
            `${label} contém campos não permitidos.`
        );
    }
}

// =====================================
// VALIDAR TEXTO
// =====================================

function normalizeText(
    value,
    label,
    {
        required = true,
        min = 1,
        max = 60
    } = {}
) {
    if (
        !required &&
        (value === undefined || value === null)
    ) {
        return "";
    }

    if (typeof value !== "string") {
        fail(`${label} inválido.`);
    }

    const text = value.trim();

    if (!text && !required) {
        return "";
    }

    if (
        text.length < min ||
        text.length > max ||
        /[\u0000-\u001F\u007F]/.test(text)
    ) {
        fail(`${label} inválido.`);
    }

    return text;
}

// =====================================
// VALIDAR INSCRIÇÃO ESTADUAL
// =====================================

function normalizeStateRegistration(value) {
    if (typeof value !== "string") {
        fail("Inscrição Estadual inválida.");
    }

    const normalized = value
        .trim()
        .replace(/[.\-\s]/g, "");

    // Formato de inscrição estadual do RJ.
    // A situação cadastral será consultada
    // posteriormente junto à SEFAZ.

    if (!/^[0-9]{8}$/.test(normalized)) {
        fail(
            "A Inscrição Estadual do RJ deve conter 8 dígitos."
        );
    }

    return normalized;
}

// =====================================
// VALIDAR CEP
// =====================================

function normalizeZipCode(value) {
    if (typeof value !== "string") {
        fail("CEP inválido.");
    }

    const zipCode = value
        .trim()
        .replace(/[-\s]/g, "");

    if (!/^[0-9]{8}$/.test(zipCode)) {
        fail("O CEP deve conter 8 dígitos.");
    }

    return zipCode;
}

// =====================================
// VALIDAR ENDEREÇO FISCAL
// =====================================

function normalizeAddress(input) {
    validateObject(
        input,
        ADDRESS_FIELDS,
        "Endereço fiscal"
    );

    const state = normalizeText(
        input.state,
        "UF",
        {
            min: 2,
            max: 2
        }
    ).toUpperCase();

    if (state !== "RJ") {
        fail(
            "Nesta etapa, somente estabelecimentos " +
            "do Rio de Janeiro são suportados."
        );
    }

    const cityCode = normalizeText(
        input.cityCode,
        "Código IBGE",
        {
            min: 7,
            max: 7
        }
    );

    if (!/^33[0-9]{5}$/.test(cityCode)) {
        fail(
            "Informe um código de município " +
            "compatível com o Rio de Janeiro."
        );
    }

    return {
        street: normalizeText(
            input.street,
            "Logradouro",
            { min: 2 }
        ),

        number: normalizeText(
            input.number,
            "Número"
        ),

        complement: normalizeText(
            input.complement,
            "Complemento",
            {
                required: false
            }
        ),

        neighborhood: normalizeText(
            input.neighborhood,
            "Bairro",
            { min: 2 }
        ),

        city: normalizeText(
            input.city,
            "Município",
            { min: 2 }
        ),

        cityCode,

        state,

        zipCode: normalizeZipCode(
            input.zipCode
        )
    };
}

// =====================================
// VALIDAR CADASTRO DO EMITENTE
// =====================================

function normalizeSettings(body) {
    validateObject(
        body,
        ALLOWED_FIELDS,
        "Cadastro fiscal"
    );

    const cnpj = normalizeCnpj(body.cnpj);

    if (!isValidCnpj(cnpj)) {
        fail("CNPJ inválido.");
    }

    if (
        !Number.isSafeInteger(body.taxRegime) ||
        ![1, 2, 3, 4].includes(body.taxRegime)
    ) {
        fail("Regime tributário inválido.");
    }

    return {
        legalName: normalizeText(
            body.legalName,
            "Razão social",
            { min: 2 }
        ),

        tradeName: normalizeText(
            body.tradeName,
            "Nome fantasia",
            {
                required: false
            }
        ),

        cnpj,

        stateRegistration:
            normalizeStateRegistration(
                body.stateRegistration
            ),

        taxRegime: body.taxRegime,

        address: normalizeAddress(
            body.address
        )
    };
}

// =====================================
// GARANTIR ÍNDICE ÚNICO
// =====================================

let indexPromise = null;

function ensureIndexes() {
    if (!indexPromise) {
        indexPromise = FiscalSettings
            .createIndexes()
            .catch(error => {
                indexPromise = null;

                throw error;
            });
    }

    return indexPromise;
}

// =====================================
// SERIALIZAR CONFIGURAÇÕES
// =====================================

function serializeSettings(store, record) {
    return {
        storeId: String(store._id),

        storeName: store.name,

        configured: Boolean(record),

        issuer: record
            ? {
                legalName: record.legalName,

                tradeName: record.tradeName,

                cnpj: record.cnpj,

                stateRegistration:
                    record.stateRegistration,

                taxRegime:
                    record.taxRegime,

                address:
                    record.address
            }
            : null,

        // Estas opções são controladas pelo
        // backend, não pelo usuário.

        documentModel: 65,

        environment: "homologation",

        emissionEnabled: false,

        registrationVerified: false,

        certificateConfigured: false,

        updatedAt:
            record?.updatedAt || null
    };
}

// =====================================
// CONSULTAR CONFIGURAÇÕES FISCAIS
// =====================================

module.exports.getFiscalSettings = async (
    req,
    res,
    next
) => {
    try {
        const record =
            await FiscalSettings.findOne({
                store: req.store._id
            }).lean();

        res.set(
            "Cache-Control",
            "no-store"
        );

        return res.status(200).json({
            settings: serializeSettings(
                req.store,
                record
            )
        });

    } catch (error) {
        return handleError(
            error,
            res,
            next
        );
    }
};

// =====================================
// SALVAR CONFIGURAÇÕES FISCAIS
// =====================================

module.exports.updateFiscalSettings = async (
    req,
    res,
    next
) => {
    try {
        const settings = normalizeSettings(
            req.body
        );

        await ensureIndexes();

        const record =
            await FiscalSettings.findOneAndUpdate(
                {
                    store: req.store._id
                },

                {
                    $set: {
                        ...settings,

                        updatedBy:
                            req.currentUser._id
                    },

                    $setOnInsert: {
                        store: req.store._id,

                        createdBy:
                            req.currentUser._id
                    }
                },

                {
                    upsert: true,

                    new: true,

                    runValidators: true,

                    setDefaultsOnInsert: true
                }
            ).lean();

        res.set(
            "Cache-Control",
            "no-store"
        );

        return res.status(200).json({
            message:
                "Configurações fiscais salvas com sucesso.",

            settings: serializeSettings(
                req.store,
                record
            )
        });

    } catch (error) {
        return handleError(
            error,
            res,
            next
        );
    }
};

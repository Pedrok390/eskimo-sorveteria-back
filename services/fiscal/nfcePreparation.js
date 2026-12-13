"use strict";

const {
    PROFILE_FIELDS,
    resolveFiscalProfile,
    validGtin
} = require("../../utils/fiscalProductSettings");

const {
    buildOfflineNfceDraft
} = require("./nfceDraft");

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
// IDENTIFICADORES
// =====================================

function identifier(value) {

    const result = String(value ?? "");

    if (!/^[a-f0-9]{24}$/i.test(result)) {

        fail("NFCE_PREPARATION_ID_INVALID");
    }

    return result.toLowerCase();
}

// =====================================
// VALIDAR VINCULO COM A UNIDADE
// =====================================

function validateStore(storeId, record) {

    if (!record) {

        fail("NFCE_PREPARATION_DATA_MISSING");
    }

    if (identifier(record.store) !== storeId) {

        fail("NFCE_PREPARATION_STORE_MISMATCH");
    }
}

// =====================================
// RESOLVER PERFIL TRIBUTARIO
// =====================================

function resolveProductTax({
    storeId,
    configuration,
    storeProduct
}) {

    storeId = identifier(storeId);

    validateStore(storeId, configuration);

    validateStore(storeId, storeProduct);

    if (

        !Number.isSafeInteger(configuration.revision) ||

        configuration.revision < 1 ||

        !Array.isArray(configuration.profiles) ||

        !Array.isArray(configuration.categoryRules) ||

        !Array.isArray(configuration.productRules)

    ) {

        fail("NFCE_PREPARATION_CONFIG_INVALID");
    }

    const storeProductId =
        identifier(storeProduct._id);

    if (

        !storeProduct.product ||

        typeof storeProduct.product.name !== "string" ||

        !storeProduct.product.name.trim() ||

        typeof storeProduct.product.category !== "string"

    ) {

        fail("NFCE_PREPARATION_PRODUCT_INVALID");
    }

    if (storeProduct.available !== true) {

        fail("NFCE_PREPARATION_PRODUCT_UNAVAILABLE");
    }

    const resolved = resolveFiscalProfile(

        configuration,

        {

            storeProductId,

            category:
                storeProduct.product.category
        }
    );

    if (!resolved.profile) {

        fail("NFCE_PREPARATION_PROFILE_MISSING");
    }

    // Nao inventar valores tributarios.
    // Validar os valores efetivamente cadastrados.

    const profile = {};

    for (const [field, pattern] of
        Object.entries(PROFILE_FIELDS)) {

        const value = resolved.profile[field];

        if (

            typeof value !== "string" ||

            (value !== "" && !pattern.test(value)) ||

            (
                field.endsWith("Rate") &&
                value !== "" &&
                Number(value) > 100
            )

        ) {

            fail("NFCE_PREPARATION_PROFILE_INVALID");
        }

        profile[field] = value;
    }

    const required = [

        "ncm",

        "cfop",

        "csosn",

        "origin",

        "pisCst",

        "cofinsCst",

        "unit"
    ];

    if (required.some(field => !profile[field])) {

        fail("NFCE_PREPARATION_PROFILE_INCOMPLETE");
    }

    // Normalizar somente representacoes
    // numericamente equivalentes a zero.

    for (const field of ["pisRate", "cofinsRate"]) {

        if (/^0+(?:\.0+)?$/.test(profile[field])) {

            profile[field] = "0";
        }
    }

    // GTIN vazio nao significa SEM GTIN.
    // Exigir classificacao explicita.

    if (

        typeof resolved.gtin !== "string" ||

        resolved.gtin === "" ||

        !validGtin(resolved.gtin)

    ) {

        fail("NFCE_PREPARATION_GTIN_REQUIRED");
    }

    return {

        storeProductId,

        profileId:
            resolved.profile.profileId,

        profileName:
            resolved.profile.name,

        source:
            resolved.source,

        revision:
            configuration.revision,

        gtin:
            resolved.gtin,

        profile
    };
}

// =====================================
// PREPARAR RASCUNHO COM DADOS CADASTRADOS
// =====================================

function prepareOfflineNfceDraft(input) {

    if (

        !input ||

        input.environment !== "homologation" ||

        input.offlineTest !== true

    ) {

        fail("NFCE_PREPARATION_OFFLINE_REQUIRED");
    }

    const storeId =
        identifier(input.storeId);

    validateStore(storeId, input.issuer);

    const tax = resolveProductTax({

        storeId,

        configuration:
            input.configuration,

        storeProduct:
            input.storeProduct
    });

    // O preco deve ser recebido em centavos
    // do fluxo interno que prepara a operacao.
    //
    // Nao utilizar automaticamente o preco
    // bruto do cadastro para uma venda real.

    const draft = buildOfflineNfceDraft({

        environment: "homologation",

        offlineTest: true,

        issuer:
            input.issuer,

        historicalTaxTest:
            input.historicalTaxTest === true,

        product: {

            code:
                tax.storeProductId,

            gtin:
                tax.gtin
        },

        profile:
            tax.profile,

        issuedAt:
            input.issuedAt,

        series:
            input.series,

        number:
            input.number,

        numericCode:
            input.numericCode,

        quantity:
            input.quantity,

        unitPriceCents:
            input.unitPriceCents
    });

    return {

        ...draft,

        storeId,

        fiscalProfile: {

            profileId:
                tax.profileId,

            profileName:
                tax.profileName,

            source:
                tax.source,

            revision:
                tax.revision
        },

        persisted: false,

        numberReserved: false,

        transmitted: false
    };
}

// =====================================
// PREPARAR VENDA COMPLETA
// =====================================

function prepareOfflineNfceBasket(input) {

    if (
        input?.environment !== "homologation" ||
        input.offlineTest !== true
    ) {

        fail("NFCE_PREPARATION_OFFLINE_REQUIRED");
    }

    const storeId = identifier(input.storeId);

    validateStore(storeId, input.issuer);
    validateStore(storeId, input.configuration);

    if (
        !Array.isArray(input.items) ||
        input.items.length === 0 ||
        input.items.length > 500 ||
        !Array.isArray(input.storeProducts)
    ) {

        fail("NFCE_PREPARATION_ITEMS_INVALID");
    }

    const catalog = new Map();

    for (const product of input.storeProducts) {

        validateStore(storeId, product);

        const id = identifier(product._id);

        if (catalog.has(id)) {

            fail("NFCE_PREPARATION_DUPLICATE_PRODUCT");
        }

        catalog.set(id, product);
    }

    const fiscalProfiles = [];

    const items = input.items.map(item => {

        const id = identifier(item?.storeProductId);

        const storeProduct = catalog.get(id);

        if (!storeProduct) {

            fail("NFCE_PREPARATION_PRODUCT_NOT_FOUND");
        }

        const tax = resolveProductTax({

            storeId,

            configuration: input.configuration,

            storeProduct
        });

        fiscalProfiles.push({

            storeProductId: id,

            profileId: tax.profileId,

            profileName: tax.profileName,

            source: tax.source,

            revision: tax.revision
        });

        return {

            product: {

                code: id,

                name: storeProduct.product.name,

                gtin: tax.gtin
            },

            profile: tax.profile,

            quantity: item.quantity,

            unitPriceCents: item.unitPriceCents,

            discountCents: item.discountCents ?? 0,

            surchargeCents: item.surchargeCents ?? 0
        };
    });

    const { buildOfflineNfceBasket } =
        require("./nfceBasket");

    const draft = (
        input.delivery !== undefined ||
        input.experimentalDeliveryTest !== undefined

            ? require("./nfceDeliveryDraft")
                .buildOfflineDeliveryDraft

            : require("./nfceBasket")
                .buildOfflineNfceBasket
    )({

        environment: "homologation",

        offlineTest: true,

        historicalTaxTest:
            input.historicalTaxTest === true,

        issuer: input.issuer,

        issuedAt: input.issuedAt,

        series: input.series,

        number: input.number,

        numericCode: input.numericCode,

        items,

        recipientCpf: input.recipientCpf,

        delivery: input.delivery,

        experimentalDeliveryTest:
            input.experimentalDeliveryTest,

        payments: input.payments
    });

    return {

        ...draft,

        storeId,

        fiscalProfiles,

        persisted: false,

        numberReserved: false,

        transmitted: false
    };
}

module.exports = {

    prepareOfflineNfceBasket,

    resolveProductTax,

    prepareOfflineNfceDraft
};

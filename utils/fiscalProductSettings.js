const PROFILE_FIELDS = Object.freeze({
    ncm: /^\d{8}$/,
    cest: /^\d{7}$/,
    cfop: /^[56]\d{3}$/,
    csosn: /^\d{3}$/,
    origin: /^[0-8]$/,
    pisCst: /^\d{2}$/,
    cofinsCst: /^\d{2}$/,
    pisRate: /^\d{1,3}(?:\.\d{1,4})?$/,
    cofinsRate: /^\d{1,3}(?:\.\d{1,4})?$/,
    unit: /^[A-Z0-9]{1,6}$/,
    ibsCbsCst: /^\d{3}$/,
    ibsCbsClass: /^\d{6}$/
});

function fail(message, statusCode = 400) {
    throw Object.assign(new Error(message), { statusCode });
}

function object(value, fields) {
    if (
        !value ||
        typeof value !== "object" ||
        Array.isArray(value) ||
        Object.keys(value).some(key => !fields.includes(key))
    ) {
        fail("Campos invalidos ou nao permitidos.");
    }
}

function text(value, max = 150, required = false) {
    if (typeof value !== "string") {
        fail("Campo textual invalido.");
    }

    const result = value.trim();

    if (
        result.length > max ||
        (required && !result) ||
        /[\u0000-\u001f\u007f]/.test(result)
    ) {
        fail("Campo textual invalido.");
    }

    return result;
}

function array(value, max) {
    if (!Array.isArray(value) || value.length > max) {
        fail("Quantidade de registros invalida.");
    }

    return value;
}

function unique(values) {
    if (new Set(values).size !== values.length) {
        fail("Existem registros duplicados.");
    }
}

function validProfileId(value) {
    return typeof value === "string" &&
        /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
}

function validGtin(value) {
    if (value === "" || value === "SEM GTIN") {
        return true;
    }

    if (!/^(?:\d{8}|\d{12}|\d{13}|\d{14})$/.test(value)) {
        return false;
    }

    let sum = 0;
    let weight = 3;

    for (let i = value.length - 2; i >= 0; i--) {
        sum += Number(value[i]) * weight;
        weight = weight === 3 ? 1 : 3;
    }

    return (10 - sum % 10) % 10 === Number(value.at(-1));
}

function normalizeConfig(body, catalog) {
    object(body, [
        "revision",
        "profiles",
        "categoryRules",
        "productRules"
    ]);

    if (
        !Number.isSafeInteger(body.revision) ||
        body.revision < 0 ||
        body.revision >= Number.MAX_SAFE_INTEGER
    ) {
        fail("Revisao invalida.");
    }

    const profiles = array(body.profiles, 100).map(profile => {
        object(profile, [
            "profileId",
            "name",
            ...Object.keys(PROFILE_FIELDS)
        ]);

        if (!validProfileId(profile.profileId)) {
            fail("Identificador de perfil invalido.");
        }

        const result = {
            profileId: profile.profileId,
            name: text(profile.name, 100, true)
        };

        for (const [field, pattern] of Object.entries(PROFILE_FIELDS)) {
            let value = text(profile[field] ?? "", 20);

            if (field.endsWith("Rate")) {
                value = value.replace(",", ".");
            }

            if (
                value &&
                (
                    !pattern.test(value) ||
                    (
                        field.endsWith("Rate") &&
                        Number(value) > 100
                    )
                )
            ) {
                fail("Formato invalido: " + field);
            }

            result[field] = value;
        }

        return result;
    });

    unique(profiles.map(item => item.profileId));
    unique(profiles.map(item => item.name.toLowerCase()));

    const profileIds = new Set(
        profiles.map(item => item.profileId)
    );

    const categories = new Set(
        catalog.map(item => item.category).filter(Boolean)
    );

    const products = new Set(
        catalog.map(item => item.storeProductId)
    );

    const categoryRules = array(body.categoryRules, 500)
        .map(rule => {
            object(rule, ["category", "profileId"]);

            if (
                !categories.has(rule.category) ||
                !profileIds.has(rule.profileId)
            ) {
                fail("Vinculo tributario de categoria invalido.");
            }

            return {
                category: rule.category,
                profileId: rule.profileId
            };
        });

    unique(categoryRules.map(item => item.category));

    const productRules = array(body.productRules, 1000)
        .map(rule => {
            object(rule, [
                "storeProductId",
                "profileId",
                "gtin"
            ]);

            const gtin = text(rule.gtin ?? "", 14);

            if (
                !products.has(rule.storeProductId) ||
                (
                    rule.profileId !== "" &&
                    !profileIds.has(rule.profileId)
                ) ||
                !validGtin(gtin)
            ) {
                fail("Vinculo tributario ou GTIN invalido.");
            }

            return {
                storeProductId: rule.storeProductId,
                profileId: rule.profileId,
                gtin
            };
        })
        .filter(rule => rule.profileId || rule.gtin);

    unique(productRules.map(item => item.storeProductId));

    return {
        revision: body.revision,
        profiles,
        categoryRules,
        productRules
    };
}

function resolveFiscalProfile(config, product) {
    const individual = config.productRules.find(rule =>
        rule.storeProductId === product.storeProductId
    );

    const category = config.categoryRules.find(rule =>
        rule.category === product.category
    );

    const profileId =
        individual?.profileId || category?.profileId || "";

    return {
        profile: config.profiles.find(
            item => item.profileId === profileId
        ) || null,

        source: individual?.profileId
            ? "individual"
            : category?.profileId
                ? "category"
                : "none",

        gtin: individual?.gtin || ""
    };
}

module.exports = {
    PROFILE_FIELDS,
    normalizeConfig,
    resolveFiscalProfile,
    validGtin
};

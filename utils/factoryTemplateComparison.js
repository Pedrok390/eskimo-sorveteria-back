const { createHash } = require("node:crypto");

function normalizeDescription(value) {
    return String(value ?? "")
        .replace(/^\s*\(ESGOTADO\)\s*/i, "")
        .normalize("NFC")
        .replace(/\s+/g, " ")
        .trim();
}

function indexProducts(metadata) {
    if (!Array.isArray(metadata?.products)) {
        throw new Error("Modelo sem produtos validos.");
    }

    const indexed = new Map();

    for (const product of metadata.products) {
        const code = product.factoryCode;

        if (
            typeof code !== "string" ||
            !/^\d{1,20}$/.test(code) ||
            indexed.has(code)
        ) {
            throw new Error(
                "Codigo de fabrica invalido ou duplicado."
            );
        }

        indexed.set(code, product);
    }

    return indexed;
}

function compareFactoryTemplates(previous, candidate) {

    const oldProducts = previous
        ? indexProducts(previous)
        : new Map();

    const newProducts = indexProducts(candidate);

    const added = [];
    const removed = [];
    const changed = [];
    const relocated = [];
    const technical = [];
    const unchanged = [];

    const summary = {
        previousProducts: oldProducts.size,
        candidateProducts: newProducts.size,

        addedProducts: 0,
        removedProducts: 0,
        changedProducts: 0,
        unchangedProducts: 0,

        priceChanges: 0,
        packagingChanges: 0,
        discountChanges: 0,
        descriptionChanges: 0,
        availabilityChanges: 0,

        becameAvailable: 0,
        becameUnavailable: 0,

        relocatedProducts: 0,
        technicalChanges: 0
    };

    for (const [code, current] of newProducts) {

        const old = oldProducts.get(code);

        if (!old) {
            added.push(current);
            continue;
        }

        const changes = [];

        function compare(field, before, after, counter) {
            if (before === after) return;

            changes.push({
                field,
                before,
                after
            });

            summary[counter]++;
        }

        compare(
            "description",
            normalizeDescription(old.description),
            normalizeDescription(current.description),
            "descriptionChanges"
        );

        compare(
            "grossCratePriceInCents",
            old.grossCratePriceInCents,
            current.grossCratePriceInCents,
            "priceChanges"
        );

        compare(
            "unitsPerCrate",
            old.unitsPerCrate,
            current.unitsPerCrate,
            "packagingChanges"
        );

        compare(
            "discountRate",
            old.discountRate,
            current.discountRate,
            "discountChanges"
        );

        compare(
            "available",
            old.available,
            current.available,
            "availabilityChanges"
        );

        if (!old.available && current.available) {
            summary.becameAvailable++;
        }

        if (old.available && !current.available) {
            summary.becameUnavailable++;
        }

        const moved =
            old.cells.quantity !==
            current.cells.quantity;

        if (moved) {
            relocated.push({
                factoryCode: code,
                description: current.description,
                before: old.cells.quantity,
                after: current.cells.quantity
            });
        }

        const technicalFields = [];

        for (const field of [
            "cells",
            "formulas",
            "configurationReferences",
            "soldOut",
            "editable"
        ]) {
            if (
                JSON.stringify(old[field]) !==
                JSON.stringify(current[field])
            ) {
                technicalFields.push(field);
            }
        }

        if (technicalFields.length) {
            technical.push({
                factoryCode: code,
                fields: technicalFields
            });
        }

        if (changes.length) {
            changed.push({
                factoryCode: code,
                description: current.description,
                changes,
                before: old,
                after: current
            });
        }

        if (
            !changes.length &&
            !technicalFields.length &&
            !moved
        ) {
            unchanged.push(code);
        }
    }

    for (const [code, product] of oldProducts) {
        if (!newProducts.has(code)) {
            removed.push(product);
        }
    }

    summary.addedProducts = added.length;
    summary.removedProducts = removed.length;
    summary.changedProducts = changed.length;
    summary.unchangedProducts = unchanged.length;
    summary.relocatedProducts = relocated.length;
    summary.technicalChanges = technical.length;

    return {
        summary,

        templateChanges: {
            discountStructureChanged: previous
                ? JSON.stringify(previous.discounts) !==
                    JSON.stringify(candidate.discounts)
                : false,

            protectionChanged: previous
                ? (
                    previous.protectedSheet !==
                        candidate.protectedSheet ||

                    JSON.stringify(previous.editableRanges) !==
                        JSON.stringify(candidate.editableRanges)
                )
                : false
        },

        added,
        removed,
        changed,
        relocated,
        technical,
        unchanged
    };
}

function createReviewToken(previous, candidate) {
    return createHash("sha256")
        .update(JSON.stringify([
            "factory-template-review-v1",
            previous ? String(previous._id) : null,
            previous?.sha256 || null,
            String(candidate._id),
            candidate.sha256
        ]))
        .digest("hex");
}

module.exports = {
    compareFactoryTemplates,
    createReviewToken
};

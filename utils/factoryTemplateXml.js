function escapeXml(value) {
    const text = String(value ?? "");

    for (const character of text) {
        const code = character.codePointAt(0);

        const valid =
            code === 9 ||
            code === 10 ||
            code === 13 ||
            (code >= 0x20 && code <= 0xD7FF) ||
            (code >= 0xE000 && code <= 0xFFFD) ||
            (code >= 0x10000 && code <= 0x10FFFF);

        if (!valid) {
            throw new Error(
                "Caractere invalido no XML."
            );
        }
    }

    return text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
}

function generateFactoryTemplateXml(template) {
    if (
        !template ||
        !Array.isArray(template.products) ||
        !template.summary ||
        !template.discounts
    ) {
        throw new Error("Modelo invalido.");
    }

    const e = escapeXml;

    const lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',

        `<modeloFabrica schemaVersion="1" parserVersion="${e(template.parserVersion)}">`,

        `  <formato>${e(template.format)}</formato>`,

        `  <sha256Original>${e(template.sha256)}</sha256Original>`,

        "  <resumo>",

        `    <totalProdutos>${e(template.summary.totalProducts)}</totalProdutos>`,

        `    <disponiveis>${e(template.summary.availableProducts)}</disponiveis>`,

        `    <indisponiveis>${e(template.summary.unavailableProducts)}</indisponiveis>`,

        `    <esgotados>${e(template.summary.soldOutProducts)}</esgotados>`,

        `    <descontosNaoClassificados>${e(template.summary.unclassifiedDiscountProducts)}</descontosNaoClassificados>`,

        "  </resumo>",

        "  <planilhas>",

        `    <pedido nome="${e(template.worksheets.order.name)}" arquivo="${e(template.worksheets.order.filename)}" />`,

        `    <configuracao nome="${e(template.worksheets.configuration.name)}" arquivo="${e(template.worksheets.configuration.filename)}" />`,

        "  </planilhas>",

        `  <protecao ativa="${e(template.protectedSheet)}">`
    ];

    for (const range of template.editableRanges) {
        lines.push(
            `    <intervalo>${e(range)}</intervalo>`
        );
    }

    lines.push(
        "  </protecao>",
        "  <descontos>"
    );

    for (const group of template.discounts.groups) {
        lines.push(
            `    <grupo taxa="${e(group.rate)}" celulaTotal="${e(group.totalCell)}">`,

            `      <descricao>${e(group.label)}</descricao>`,

            `      <formula>${e(group.formula)}</formula>`
        );

        for (const range of group.ranges) {
            lines.push(
                `      <intervalo>${e(range)}</intervalo>`
            );
        }

        lines.push("    </grupo>");
    }

    lines.push(
        "  </descontos>",
        "  <produtos>"
    );

    for (const product of template.products) {
        lines.push(
            `    <produto codigo="${e(product.factoryCode)}" disponivel="${e(product.available)}" esgotado="${e(product.soldOut)}" editavel="${e(product.editable)}">`,

            `      <descricao>${e(product.description)}</descricao>`,

            `      <unidadesPorEngradado>${e(product.unitsPerCrate)}</unidadesPorEngradado>`,

            `      <valorBrutoEngradado moeda="BRL" centavos="${e(product.grossCratePriceInCents)}" />`,

            `      <desconto taxa="${e(product.discountRate)}" />`,

            `      <localizacao linha="${e(product.row)}" bloco="${e(product.block)}" />`,

            `      <celulas engradados="${e(product.cells.quantity)}" codigo="${e(product.cells.code)}" unidades="${e(product.cells.units)}" descricao="${e(product.cells.description)}" valor="${e(product.cells.price)}" />`,

            "      <formulas>",

            `        <unidades>${e(product.formulas.units)}</unidades>`,

            `        <valor>${e(product.formulas.price)}</valor>`,

            "      </formulas>",

            `      <referenciasConfiguracao unidades="${e(product.configurationReferences.units)}" valor="${e(product.configurationReferences.price)}" />`,

            "    </produto>"
        );
    }

    lines.push(
        "  </produtos>",
        "</modeloFabrica>"
    );

    return lines.join("\n") + "\n";
}

module.exports = {
    generateFactoryTemplateXml
};
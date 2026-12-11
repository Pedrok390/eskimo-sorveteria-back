const yauzl = require("yauzl");
const yazl = require("yazl");

const { SaxesParser } = require("saxes");
const { createHash } = require("node:crypto");

const {
    parseFactoryTemplate
} = require("./factoryTemplateParser");

const {
    calculateFactoryOrder
} = require("./factoryOrderCalculator");

const MAX_FILE_SIZE = 5 * 1024 * 1024;
const MAX_EXPANDED_SIZE = 32 * 1024 * 1024;
const MAX_ENTRIES = 500;

const SHEET_NAMESPACE =
    "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

function fail(message) {

    throw Object.assign(
        new Error(message),

        {
            statusCode: 409,
            code: "INVALID_FACTORY_ORDER_WORKBOOK"
        }
    );
}

function sha256(buffer) {

    return createHash("sha256")
        .update(buffer)
        .digest("hex");
}

// =====================================
// LER TODOS OS ARQUIVOS DO XLSX
// =====================================

function readWorkbookEntries(buffer) {

    if (
        !Buffer.isBuffer(buffer) ||
        !buffer.length ||
        buffer.length > MAX_FILE_SIZE
    ) {
        fail("Arquivo XLSX inválido.");
    }

    return new Promise((resolve, reject) => {

        yauzl.fromBuffer(
            buffer,

            {
                lazyEntries: true,
                validateEntrySizes: true,
                strictFileNames: true
            },

            (error, zip) => {

                if (error) {
                    reject(error);
                    return;
                }

                const entries = new Map();

                let count = 0;
                let expanded = 0;
                let stopped = false;

                function stop(error) {

                    if (stopped) return;

                    stopped = true;

                    zip.close();

                    reject(error);
                }

                zip.on("error", stop);

                zip.on("end", () => {

                    if (!stopped) {
                        resolve(entries);
                    }
                });

                zip.on("entry", entry => {

                    if (stopped) return;

                    const name = entry.fileName;

                    count++;

                    expanded +=
                        entry.uncompressedSize;

                    if (
                        count > MAX_ENTRIES ||

                        expanded > MAX_EXPANDED_SIZE ||

                        entries.has(name) ||

                        (entry.generalPurposeBitFlag & 1) ||

                        /vbaProject|externalLinks\/|embeddings\/|_xmlsignatures\//i
                            .test(name)
                    ) {

                        stop(
                            new Error(
                                "Conteúdo compactado não permitido."
                            )
                        );

                        return;
                    }

                    if (name.endsWith("/")) {

                        if (entry.uncompressedSize !== 0) {

                            stop(
                                new Error(
                                    "Diretório inválido no XLSX."
                                )
                            );

                            return;
                        }

                        entries.set(
                            name,
                            Buffer.alloc(0)
                        );

                        zip.readEntry();

                        return;
                    }

                    zip.openReadStream(
                        entry,

                        (error, stream) => {

                            if (error) {
                                stop(error);
                                return;
                            }

                            const chunks = [];

                            let size = 0;

                            stream.on("error", stop);

                            stream.on("data", chunk => {

                                size += chunk.length;

                                if (
                                    size >
                                    entry.uncompressedSize
                                ) {

                                    stream.destroy();

                                    stop(
                                        new Error(
                                            "Tamanho de arquivo inconsistente."
                                        )
                                    );

                                    return;
                                }

                                chunks.push(chunk);
                            });

                            stream.on("end", () => {

                                if (stopped) return;

                                if (
                                    size !==
                                    entry.uncompressedSize
                                ) {

                                    stop(
                                        new Error(
                                            "Arquivo incompleto."
                                        )
                                    );

                                    return;
                                }

                                entries.set(
                                    name,

                                    Buffer.concat(chunks)
                                );

                                zip.readEntry();
                            });
                        }
                    );
                });

                zip.readEntry();
            }
        );
    });
}

// =====================================
// COMPACTAR ARQUIVOS PRESERVADOS
// =====================================

function writeWorkbookEntries(entries) {

    return new Promise((resolve, reject) => {

        const zip = new yazl.ZipFile();

        const chunks = [];

        let size = 0;
        let stopped = false;

        function stop(error) {

            if (stopped) return;

            stopped = true;

            zip.outputStream.destroy();

            reject(error);
        }

        zip.on("error", stop);

        zip.outputStream.on("error", stop);

        zip.outputStream.on("data", chunk => {

            size += chunk.length;

            if (size > MAX_FILE_SIZE) {

                stop(
                    new Error(
                        "Planilha gerada excede 5 MB."
                    )
                );

                return;
            }

            chunks.push(chunk);
        });

        zip.outputStream.on("end", () => {

            if (!stopped) {
                resolve(Buffer.concat(chunks));
            }
        });

        try {

            for (const [name, buffer] of entries) {

                if (name.endsWith("/")) {

                    zip.addEmptyDirectory(name);

                } else {

                    zip.addBuffer(buffer, name);
                }
            }

            zip.end();

        } catch (error) {
            stop(error);
        }
    });
}

// =====================================
// VALIDAR CELULAS NUMERICAS
// =====================================

function inspectQuantityCells(xml, targets) {

    if (
        typeof xml !== "string" ||

        /<!DOCTYPE|<!ENTITY/i.test(xml)
    ) {
        fail("XML da planilha inválido.");
    }

    const parser = new SaxesParser({
        xmlns: true
    });

    const stack = [];

    const cells = new Map();

    let current = null;

    parser.on("error", error => {
        throw error;
    });

    parser.on("opentag", tag => {

        stack.push(tag.local);

        if (
            tag.local === "c" &&

            tag.uri === SHEET_NAMESPACE &&

            stack.join("/") ===
                "worksheet/sheetData/row/c"
        ) {

            const address =
                tag.attributes.r?.value;

            if (!targets.has(address)) {
                return;
            }

            if (cells.has(address)) {
                fail(
                    "Célula de quantidade duplicada."
                );
            }

            const type =
                tag.attributes.t?.value || "n";

            if (type !== "n") {
                fail(
                    "Célula não numérica: " +
                    address
                );
            }

            current = {
                address,
                text: "",
                valueCount: 0
            };

            cells.set(address, current);

            return;
        }

        if (current) {

            if (
                tag.local !== "v" ||

                tag.uri !== SHEET_NAMESPACE ||

                stack.length !== 5 ||

                current.valueCount !== 0
            ) {

                fail(
                    "Célula de quantidade possui conteúdo não autorizado."
                );
            }

            current.valueCount++;
        }
    });

    parser.on("text", text => {

        if (!current) return;

        if (stack.at(-1) === "v") {

            current.text += text;

        } else if (text.trim()) {

            fail(
                "Conteúdo inesperado na célula."
            );
        }
    });

    parser.on("cdata", () => {

        if (current) {
            fail("CDATA não permitido.");
        }
    });

    parser.on("closetag", () => {

        if (
            current &&
            stack.length === 4
        ) {

            current = null;
        }

        stack.pop();
    });

    parser.write(xml).close();

    if (cells.size !== targets.size) {

        fail(
            "Uma ou mais células não foram encontradas."
        );
    }

    return cells;
}

function numericCellValue(cell) {

    if (!cell.valueCount) {
        return null;
    }

    const text = cell.text.trim();

    if (
        !text ||
        !Number.isFinite(Number(text))
    ) {

        fail("Valor numérico inválido.");
    }

    return Number(text);
}

// =====================================
// ALTERAR SOMENTE AS QUANTIDADES
// =====================================

function patchQuantityCells(xml, quantities) {

    if (
        !(quantities instanceof Map) ||
        !quantities.size
    ) {

        fail("Quantidades não informadas.");
    }

    for (const [address, quantity] of quantities) {

        if (
            !/^[A-Z]{1,3}[1-9]\d*$/.test(address) ||

            !Number.isSafeInteger(quantity) ||

            quantity < 1 ||

            quantity > 10000
        ) {

            fail(
                "Endereço ou quantidade inválida."
            );
        }
    }

    if (/<!--|<!\[CDATA\[/i.test(xml)) {

        fail(
            "Estrutura XML requer revisão do exportador."
        );
    }

    const before =
        inspectQuantityCells(
            xml,
            quantities
        );

    for (const cell of before.values()) {

        const value =
            numericCellValue(cell);

        if (value !== null && value !== 0) {

            fail(
                "O modelo contém uma quantidade anterior."
            );
        }
    }

    const changed = new Set();

    const replacements = [];

    const sheetDataPattern =
        /(<sheetData(?:\s[^<>]*)?>)([\s\S]*?)(<\/sheetData\s*>)/g;

    let sheetDataCount = 0;

    const output = xml.replace(

        sheetDataPattern,

        (full, start, content, end) => {

            sheetDataCount++;

            const patched = content.replace(

                /<c(?=[\s/>])([^<>]*?)(?:\/>|>([\s\S]*?)<\/c\s*>)/g,

                (original, attributes, body) => {

                    const addressMatch =
                        /(?:^|\s)r\s*=\s*(?:"([^"]+)"|'([^']+)')/
                            .exec(attributes);

                    if (!addressMatch) {
                        return original;
                    }

                    const address =
                        addressMatch[1] ||
                        addressMatch[2];

                    if (!quantities.has(address)) {
                        return original;
                    }

                    if (changed.has(address)) {

                        fail(
                            "Célula repetida: " +
                            address
                        );
                    }

                    const oldBody =
                        body === undefined
                            ? ""
                            : body;

                    if (
                        !/^\s*(?:<v>\s*[^<>]*\s*<\/v>)?\s*$/
                            .test(oldBody)
                    ) {

                        fail(
                            "Conteúdo não suportado: " +
                            address
                        );
                    }

                    const quantity =
                        quantities.get(address);

                    const replacement =
                        "<c" +
                        attributes +
                        "><v>" +
                        quantity +
                        "</v></c>";

                    changed.add(address);

                    replacements.push({
                        address,
                        quantity,
                        original,
                        replacement
                    });

                    return replacement;
                }
            );

            return start + patched + end;
        }
    );

    if (
        sheetDataCount !== 1 ||

        changed.size !== quantities.size
    ) {

        fail(
            "Não foi possível preencher todas as células."
        );
    }

    // Conferir o resultado usando
    // um interpretador XML independente.

    const after =
        inspectQuantityCells(
            output,
            quantities
        );

    for (const [address, expected] of quantities) {

        if (
            numericCellValue(
                after.get(address)
            ) !== expected
        ) {

            fail(
                "Quantidade gerada incorretamente: " +
                address
            );
        }
    }

    // Provar que todas as demais partes
    // da aba continuam iguais.

    let restored = output;

    for (const change of replacements) {

        if (
            restored.split(change.replacement)
                .length !== 2
        ) {

            fail(
                "Não foi possível verificar a alteração."
            );
        }

        restored = restored.replace(

            change.replacement,

            () => change.original
        );
    }

    if (restored !== xml) {

        fail(
            "O XML sofreu alterações não autorizadas."
        );
    }

    return {

        xml: output,

        changedCells:
            replacements.map(item => ({
                address: item.address,
                quantity: item.quantity
            }))
    };
}

// =====================================
// CONFERIR PEDIDO SALVO
// =====================================

function verifyOrder(metadata, order) {

    if (
        order?.status !== "draft" ||

        !Array.isArray(order.items) ||

        !order.totals
    ) {

        fail(
            "Pedido indisponível para geração."
        );
    }

    const calculated =
        calculateFactoryOrder(

            metadata,

            order.items.map(item => ({
                factoryCode: item.factoryCode,
                crates: item.crates
            }))
        );

    const fields = [
        "factoryCode",
        "description",
        "crates",
        "unitsPerCrate",
        "factoryUnits",
        "grossCratePriceInCents",
        "discountRate",
        "quantityCell",
        "discountGroupCell",
        "grossInCents",
        "discountInCents",
        "netInCents"
    ];

    for (
        let i = 0;
        i < calculated.items.length;
        i++
    ) {

        for (const field of fields) {

            if (
                calculated.items[i][field] !==
                order.items[i][field]
            ) {

                fail(
                    "Pedido incompatível com o modelo: " +
                    field
                );
            }
        }
    }

    for (
        const field
        of Object.keys(calculated.totals)
    ) {

        if (
            calculated.totals[field] !==
            order.totals[field]
        ) {

            fail(
                "Totais do pedido inconsistentes."
            );
        }
    }

    return calculated;
}

// =====================================
// GERADOR PRINCIPAL
// =====================================



// =====================================
// RECALCULAR FORMULAS DA FABRICA
// =====================================

function readFormulaCells(xml) {

    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) {
        fail("XML não permitido.");
    }

    const parser = new SaxesParser({
        xmlns: true
    });

    const cells = new Map();
    const stack = [];

    let current = null;

    parser.on("error", error => {
        throw error;
    });

    parser.on("opentag", tag => {

        stack.push(tag.local);

        if (
            tag.uri === SHEET_NAMESPACE &&

            stack.join("/") ===
                "worksheet/sheetData/row/c"
        ) {

            current = {
                address: tag.attributes.r?.value,

                type: tag.attributes.t?.value || "n",

                value: "",
                formula: "",
                hasFormula: false,

                formulaType: "",
                sharedIndex: "",
                sharedRange: ""
            };
        }

        if (current && tag.local === "f") {

            current.hasFormula = true;

            current.formulaType =
                tag.attributes.t?.value || "normal";

            current.sharedIndex =
                tag.attributes.si?.value || "";

            current.sharedRange =
                tag.attributes.ref?.value || "";
        }
    });

    parser.on("text", text => {

        if (!current) return;

        if (stack.at(-1) === "f") {
            current.formula += text;
        }

        if (stack.at(-1) === "v") {
            current.value += text;
        }
    });

    parser.on("closetag", () => {

        if (
            current &&

            stack.join("/") ===
                "worksheet/sheetData/row/c"
        ) {

            if (
                !current.address ||
                cells.has(current.address)
            ) {
                fail("Célula inválida ou duplicada.");
            }

            cells.set(
                current.address,
                current
            );

            current = null;
        }

        stack.pop();
    });

    parser.write(xml).close();

    return cells;
}

function formulaCoordinate(address) {

    const match =
        /^([A-Z]{1,3})([1-9]\d*)$/
            .exec(
                address
                    .replace(/\$/g, "")
                    .toUpperCase()
            );

    if (!match) {
        fail("Endereço de fórmula inválido.");
    }

    let column = 0;

    for (const letter of match[1]) {

        column = column * 26 +
            letter.charCodeAt(0) - 64;
    }

    const row = Number(match[2]);

    if (column > 16384 || row > 1048576) {
        fail("Endereço fora dos limites do Excel.");
    }

    return { column, row };
}

function formulaInsideRange(address, range) {

    const parts = range.split(":");

    if (parts.length > 2) {
        fail("Intervalo de fórmula inválido.");
    }

    const point = formulaCoordinate(address);

    const first =
        formulaCoordinate(parts[0]);

    const last =
        formulaCoordinate(parts[1] || parts[0]);

    return (

        point.column >=
            Math.min(first.column, last.column) &&

        point.column <=
            Math.max(first.column, last.column) &&

        point.row >=
            Math.min(first.row, last.row) &&

        point.row <=
            Math.max(first.row, last.row)
    );
}

function normalizedFormula(formula) {

    return String(formula || "")
        .replace(/[\s$]/g, "")
        .toUpperCase();
}

function readFormulaNumber(cell) {

    if (
        !cell ||

        cell.type !== "n" ||

        cell.value.trim() === ""
    ) {

        fail(
            "Valor numérico inválido: " +
            (cell?.address || "célula ausente")
        );
    }

    const value = Number(cell.value);

    if (!Number.isFinite(value)) {
        fail("Valor numérico não finito.");
    }

    return value;
}

function roundFormulaCents(value) {

    const cents =
        Math.round(value * 100 + 0.0000001);

    if (!Number.isSafeInteger(cents)) {
        fail("Valor financeiro fora dos limites.");
    }

    return cents;
}

// =====================================
// RESOLVER FORMULA COMPARTILHADA
// =====================================

function resolveDiscountFormula(
    cell,
    anchor
) {

    if (!cell?.hasFormula) {
        fail("Fórmula de desconto ausente.");
    }

    if (cell.formula.trim()) {

        if (
            !["normal", "shared"]
                .includes(cell.formulaType)
        ) {
            fail("Tipo de fórmula não suportado.");
        }

        return cell.formula;
    }

    if (

        cell.formulaType !== "shared" ||

        anchor?.formulaType !== "shared" ||

        cell.sharedIndex === "" ||

        cell.sharedIndex !== anchor.sharedIndex ||

        !anchor.sharedRange ||

        !anchor.formula ||

        !formulaInsideRange(
            cell.address,
            anchor.sharedRange
        )

    ) {
        fail(
            "Fórmula compartilhada não reconhecida: " +
            cell.address
        );
    }

    const from =
        formulaCoordinate(anchor.address);

    const to =
        formulaCoordinate(cell.address);

    if (from.column !== to.column) {
        fail("Deslocamento de fórmula não suportado.");
    }

    const offset = to.row - from.row;

    // Esta expansão suporta somente a
    // multiplicação utilizada nos descontos.

    if (
        !/^\$?[A-Z]{1,3}\$?\d+\s*\*\s*\$?[A-Z]{1,3}\$?\d+$/i
            .test(anchor.formula)
    ) {
        fail("Fórmula compartilhada incompatível.");
    }

    return anchor.formula.replace(

        /(\$?[A-Z]{1,3})(\$?)([1-9]\d*)/gi,

        (full, column, absolute, row) => {

            const shifted = absolute
                ? Number(row)
                : Number(row) + offset;

            if (shifted < 1) {
                fail("Referência compartilhada inválida.");
            }

            return column + absolute + shifted;
        }
    );
}

// =====================================
// CALCULAR FORMULAS SUM
// =====================================

function calculateFormulaSum(
    cell,
    cells,
    values
) {

    const formula =
        normalizedFormula(cell?.formula);

    const match =
        /^SUM\(([^()]+)\)$/.exec(formula);

    if (!cell?.hasFormula || !match) {
        fail(
            "Fórmula SUM não reconhecida: " +
            cell?.address
        );
    }

    const ranges = match[1].split(",");

    let total = 0;

    for (const range of ranges) {

        // Validar inclusive intervalos vazios.

        formulaInsideRange("A1", range);

        for (const [address, source] of cells) {

            if (
                !formulaInsideRange(
                    address,
                    range
                )
            ) {
                continue;
            }

            if (values.has(address)) {

                total += values.get(address);

                continue;
            }

            if (source.hasFormula) {

                fail(
                    "Dependência não recalculada: " +
                    address
                );
            }

            if (source.type === "e") {
                fail("Erro numérico na planilha.");
            }

            if (
                source.type === "n" &&

                source.value.trim() !== ""
            ) {

                total +=
                    readFormulaNumber(source);
            }
        }
    }

    if (!Number.isFinite(total)) {
        fail("Resultado SUM inválido.");
    }

    return total;
}

// =====================================
// ATUALIZAR CACHE SEM ALTERAR FORMULAS
// =====================================

function patchFormulaCaches(
    xml,
    expected
) {

    const before = readFormulaCells(xml);

    const changed = new Set();

    let sheetDataCount = 0;

    const output = xml.replace(

        /(<sheetData(?:\s[^<>]*)?>)([\s\S]*?)(<\/sheetData\s*>)/g,

        (full, start, content, end) => {

            sheetDataCount++;

            const patched = content.replace(

                /<c(?=[\s/>])([^<>]*?)(?:\/>|>([\s\S]*?)<\/c\s*>)/g,

                (original, attributes, body) => {

                    const addressMatch =
                        /(?:^|\s)r\s*=\s*(?:"([^"]+)"|'([^']+)')/
                            .exec(attributes);

                    if (!addressMatch) {
                        return original;
                    }

                    const address =
                        addressMatch[1] ||
                        addressMatch[2];

                    if (!expected.has(address)) {
                        return original;
                    }

                    const cell = before.get(address);

                    if (
                        !cell?.hasFormula ||

                        cell.type !== "n" ||

                        changed.has(address) ||

                        !Number.isFinite(
                            expected.get(address)
                        )
                    ) {
                        fail(
                            "Cache inválido: " +
                            address
                        );
                    }

                    const value =
                        expected.get(address);

                    changed.add(address);

                    if (
                        cell.value.trim() !== "" &&

                        Number(cell.value) === value
                    ) {
                        return original;
                    }

                    // Preservar integralmente a tag
                    // da fórmula, incluindo atributos
                    // de fórmulas compartilhadas.

                    const match =
                        /^(\s*<f(?=[\s/>])[^<>]*?(?:\/>|>[^<>]*<\/f\s*>)\s*)(?:<v\s*\/>|<v\s*>[^<>]*<\/v\s*>)?(\s*)$/
                            .exec(body || "");

                    if (!match) {
                        fail(
                            "Estrutura de cache não suportada: " +
                            address
                        );
                    }

                    return (

                        "<c" +
                        attributes +
                        ">" +

                        match[1] +

                        "<v>" +
                        String(value) +
                        "</v>" +

                        match[2] +

                        "</c>"
                    );
                }
            );

            return start + patched + end;
        }
    );

    if (
        sheetDataCount !== 1 ||

        changed.size !== expected.size
    ) {
        fail("Nem todas as fórmulas foram atualizadas.");
    }

    // Auditar todas as fórmulas e seus
    // atributos após o preenchimento.

    const after =
        readFormulaCells(output);

    if (after.size !== before.size) {
        fail("Quantidade de células alterada.");
    }

    for (const [address, cell] of before) {

        const result = after.get(address);

        if (!result) {
            fail("Célula removida indevidamente.");
        }

        for (const field of [
            "type",
            "formula",
            "hasFormula",
            "formulaType",
            "sharedIndex",
            "sharedRange"
        ]) {

            if (cell[field] !== result[field]) {
                fail(
                    "Fórmula alterada: " +
                    address
                );
            }
        }

        if (expected.has(address)) {

            if (
                result.value.trim() === "" ||

                Number(result.value) !==
                    expected.get(address)
            ) {
                fail(
                    "Cache inconsistente: " +
                    address
                );
            }

        } else if (cell.value !== result.value) {

            fail(
                "Valor não autorizado alterado: " +
                address
            );
        }
    }

    return output;
}

// =====================================
// CONFIGURAR RECALCULO AUTOMATICO
// =====================================

function enableWorkbookRecalculation(xml) {

    const matches =
        xml.match(/<calcPr\b[^<>]*\/>/g);

    if (matches?.length !== 1) {

        fail(
            "Configuração de recálculo não reconhecida."
        );
    }

    let tag = matches[0];

    const attributes = {
        calcMode: "auto",
        fullCalcOnLoad: "1",
        forceFullCalc: "1"
    };

    for (const [name, value] of Object.entries(
        attributes
    )) {

        const pattern = new RegExp(

            "(\\s" + name +
            "\\s*=\\s*)(?:\"[^\"]*\"|'[^']*')",

            "g"
        );

        if (tag.match(pattern)?.length > 1) {
            fail("Atributo de recálculo duplicado.");
        }

        if (tag.match(pattern)) {

            tag = tag.replace(

                pattern,

                (full, prefix) =>
                    prefix + '"' + value + '"'
            );

        } else {

            tag = tag.replace(
                /\/>$/,

                " " + name +
                '="' + value + '"/>'
            );
        }
    }

    const updated =
        xml.replace(matches[0], tag);

    // Conferir a validade do XML final.

    const parser = new SaxesParser({
        xmlns: true
    });

    parser.on("error", error => {
        throw error;
    });

    parser.write(updated).close();

    return updated;
}

// =====================================
// RECALCULAR PLANILHA COMPLETA
// =====================================

function recalculateFactoryWorkbook(
    entries,
    metadata,
    calculated
) {

    const worksheet =
        metadata.worksheets.order.filename;

    const xml =
        entries.get(worksheet).toString("utf8");

    const cells =
        readFormulaCells(xml);

    const quantities = new Map(

        calculated.items.map(item => [
            item.factoryCode,
            item.crates
        ])
    );

    const values = new Map();
    const formulaValues = new Map();

    function setFormula(address, value) {

        if (
            !cells.get(address)?.hasFormula ||

            !Number.isFinite(value) ||

            formulaValues.has(address)
        ) {
            fail(
                "Fórmula inválida ou duplicada: " +
                address
            );
        }

        values.set(address, value);

        formulaValues.set(address, value);
    }

    // =====================================
    // FORMULAS DOS PRODUTOS
    // =====================================

    for (const product of metadata.products) {

        const quantity =
            quantities.get(product.factoryCode) || 0;

        const units =
            quantity * product.unitsPerCrate;

        const price =
            quantity *
            product.grossCratePriceInCents / 100;

        for (const field of ["units", "price"]) {

            const actual =
                cells.get(product.cells[field]);

            if (
                !actual?.hasFormula ||

                actual.formula !==
                    product.formulas[field]
            ) {

                fail(
                    "Fórmula de produto incompatível."
                );
            }
        }

        values.set(
            product.cells.quantity,
            quantity
        );

        setFormula(
            product.cells.units,
            units
        );

        setFormula(
            product.cells.price,
            price
        );
    }

    // =====================================
    // IDENTIFICAR ESTRUTURA DO RESUMO
    // =====================================

    const groups =
        metadata.discounts.groups;

    if (groups.length !== 2) {

        fail(
            "Modelo com quantidade de descontos não suportada."
        );
    }

    const rate1 =
        readFormulaNumber(cells.get("E4"));

    const rate2 =
        readFormulaNumber(cells.get("E5"));

    const group1 = groups.find(
        group =>
            Math.abs(group.rate - rate1) < 0.00000001
    );

    const group2 = groups.find(
        group =>
            Math.abs(group.rate - rate2) < 0.00000001
    );

    if (
        !group1 ||

        !group2 ||

        group1 === group2 ||

        !/^L[1-9]\d*$/.test(group1.totalCell)
    ) {
        fail("Grupos de desconto incompatíveis.");
    }

    const row =
        formulaCoordinate(group1.totalCell).row;

    const addresses = {

        crates: "L" + (row - 1),

        gross1: "L" + row,

        gross2: "L" + (row + 1),

        extra: "L" + (row + 2),

        discount1: "L" + (row + 3),

        discount2: "L" + (row + 4),

        net: "L" + (row + 5)
    };

    if (group2.totalCell !== addresses.gross2) {

        fail(
            "Posição dos descontos incompatível."
        );
    }

    // =====================================
    // TOTAL DE ENGRADADOS
    // =====================================

    const totalCrates =
        calculateFormulaSum(

            cells.get(addresses.crates),

            cells,

            values
        );

    if (
        totalCrates !==
        calculated.totals.totalCrates
    ) {

        fail(
            "Total de engradados divergente."
        );
    }

    setFormula(
        addresses.crates,
        totalCrates
    );

    // =====================================
    // VALORES BRUTOS DOS GRUPOS
    // =====================================

    const gross1 = calculateFormulaSum(
        cells.get(addresses.gross1),
        cells,
        values
    );

    const gross2 = calculateFormulaSum(
        cells.get(addresses.gross2),
        cells,
        values
    );

    setFormula(addresses.gross1, gross1);

    setFormula(addresses.gross2, gross2);

    // =====================================
    // VALIDAR FORMULAS DE DESCONTO
    // =====================================

    const discountCell1 =
        cells.get(addresses.discount1);

    const discountCell2 =
        cells.get(addresses.discount2);

    const formula1 =
        resolveDiscountFormula(
            discountCell1,
            discountCell1
        );

    const formula2 =
        resolveDiscountFormula(
            discountCell2,
            discountCell1
        );

    if (
        normalizedFormula(formula1) !==
            addresses.gross1 + "*E4" ||

        normalizedFormula(formula2) !==
            addresses.gross2 + "*E5"
    ) {

        fail(
            "Fórmulas de desconto divergentes."
        );
    }

    const discount1 = gross1 * rate1;

    const discount2 = gross2 * rate2;

    setFormula(
        addresses.discount1,
        discount1
    );

    setFormula(
        addresses.discount2,
        discount2
    );

    // =====================================
    // CONFERIR RESULTADOS POR GRUPO
    // =====================================

    for (const group of [

        {
            address: addresses.gross1,
            gross: gross1,
            discount: discount1
        },

        {
            address: addresses.gross2,
            gross: gross2,
            discount: discount2
        }

    ]) {

        const expected =
            calculated.discountGroups.find(
                item =>
                    item.totalCell === group.address
            );

        const expectedGross =
            expected?.grossInCents || 0;

        const expectedNet =
            expected?.netInCents || 0;

        if (

            roundFormulaCents(group.gross) !==
                expectedGross ||

            roundFormulaCents(
                group.gross - group.discount
            ) !== expectedNet
        ) {

            fail(
                "Valor do grupo divergente: " +
                group.address
            );
        }
    }

    // =====================================
    // CONFERIR VALOR ADICIONAL
    // =====================================

    const extraCell =
        cells.get(addresses.extra);

    let extra = 0;

    if (extraCell) {

        if (extraCell.hasFormula) {
            fail("Valor adicional não suportado.");
        }

        if (extraCell.value.trim() !== "") {

            extra =
                readFormulaNumber(extraCell);
        }
    }

    if (extra !== 0) {
        fail(
            "Modelo contém valor adicional não contabilizado."
        );
    }

    // =====================================
    // CONFERIR FORMULA DO TOTAL FINAL
    // =====================================

    const expectedFormula =

        "(" +

        addresses.gross1 + "+" +

        addresses.extra + "+" +

        addresses.gross2 +

        ")-(" +

        addresses.discount1 + "+" +

        addresses.discount2 +

        ")";

    const netCell =
        cells.get(addresses.net);

    if (
        normalizedFormula(netCell?.formula) !==
        expectedFormula
    ) {
        fail("Fórmula do total final não reconhecida.");
    }

    const gross =
        gross1 + gross2 + extra;

    const net =
        gross - discount1 - discount2;

    setFormula(
        addresses.net,
        net
    );

    if (

        roundFormulaCents(gross) !==
            calculated.totals.grossInCents ||

        roundFormulaCents(net) !==
            calculated.totals.netInCents ||

        roundFormulaCents(gross) -
            roundFormulaCents(net) !==
            calculated.totals.discountInCents

    ) {

        fail(
            "Total do Excel divergente do pedido."
        );
    }

    // Nenhuma fórmula desconhecida poderá
    // permanecer sem validação nesta aba.

    for (const cell of cells.values()) {

        if (
            cell.hasFormula &&

            !formulaValues.has(cell.address)
        ) {

            fail(
                "Fórmula não suportada: " +
                cell.address
            );
        }
    }

    // =====================================
    // ATUALIZAR O XLSX
    // =====================================

    const updated =
        patchFormulaCaches(
            xml,
            formulaValues
        );

    entries.set(
        worksheet,

        Buffer.from(updated, "utf8")
    );

    const workbook =
        entries.get("xl/workbook.xml");

    if (!workbook) {
        fail("Workbook não encontrado.");
    }

    entries.set(

        "xl/workbook.xml",

        Buffer.from(

            enableWorkbookRecalculation(
                workbook.toString("utf8")
            ),

            "utf8"
        )
    );

    return {

        recalculatedCells:
            formulaValues.size,

        summaryCells:
            addresses,

        grossInCents:
            roundFormulaCents(gross),

        netInCents:
            roundFormulaCents(net)
    };
}


async function generateFactoryOrderWorkbook(
    originalBuffer,
    order,
    header
) {

    if (
        !Buffer.isBuffer(originalBuffer) ||

        sha256(originalBuffer) !==
            order?.templateSha256
    ) {

        fail(
            "Integridade do modelo original inválida."
        );
    }

    // Reinterpretar o próprio arquivo
    // original, sem confiar apenas nos
    // endereços armazenados no banco.

    const metadata =
        await parseFactoryTemplate(
            originalBuffer
        );

    const calculated =
        verifyOrder(metadata, order);

    const entries =
        await readWorkbookEntries(
            originalBuffer
        );

    const worksheet =
        metadata.worksheets.order.filename;

    const originalXml =
        entries.get(worksheet);

    if (!originalXml) {

        fail(
            "Aba PEDIDO não encontrada."
        );
    }

    const quantities = new Map();

    for (const item of calculated.items) {

        if (
            quantities.has(item.quantityCell)
        ) {

            fail(
                "Célula de quantidade duplicada."
            );
        }

        quantities.set(
            item.quantityCell,
            item.crates
        );
    }

    const xml =
        originalXml.toString("utf8");

    if (
        !Buffer.from(xml, "utf8")
            .equals(originalXml)
    ) {

        fail(
            "Codificação do XML não suportada."
        );
    }

    const patched =
        patchQuantityCells(
            xml,
            quantities
        );

    const modified =
        new Map(entries);

    modified.set(
        worksheet,

        Buffer.from(
            patched.xml,
            "utf8"
        )
    );

    const recalculation =
        recalculateFactoryWorkbook(
            modified,
            metadata,
            calculated
        );

    // APIs de exportacao e envio fornecem o cabecalho fiscal.
    // Chamadas internas antigas sem cabecalho permanecem compativeis.
    let headerCells = [];
    if (header !== undefined) {
        const { patchFactoryOrderHeader } = require("./factoryOrderWorkbookHeader");
        const filled = patchFactoryOrderHeader(modified, worksheet, header);
        modified.set(worksheet, Buffer.from(filled.xml, "utf8"));
        modified.set("xl/styles.xml", Buffer.from(filled.stylesXml, "utf8"));
        headerCells = filled.changedCells;
    }

    const modifiedCount =
        [...entries.keys()].filter(
            name =>
                !entries.get(name)
                    .equals(modified.get(name))
        ).length;

    const result =
        await writeWorkbookEntries(
            modified
        );

    // =====================================
    // AUDITAR O ARQUIVO FINAL
    // =====================================

    const verified =
        await readWorkbookEntries(
            result
        );

    if (
        verified.size !== entries.size
    ) {

        fail(
            "Quantidade de arquivos internos alterada."
        );
    }

    for (const [name, content] of modified) {

        if (
            !verified.has(name) ||

            !verified.get(name).equals(content)
        ) {

            fail(
                "Falha na integridade do arquivo: " +
                name
            );
        }
    }

    if (
        sha256(originalBuffer) !==
        order.templateSha256
    ) {

        fail(
            "O modelo original foi modificado."
        );
    }

    return {

        buffer: result,

        sha256: sha256(result),

        worksheet,

        changedCells:
            patched.changedCells,

        audit: {

            headerCells,

            originalSha256:
                order.templateSha256,

            totalEntries:
                entries.size,

            preservedEntries: entries.size - modifiedCount,

            modifiedEntries: modifiedCount,

            totals:
                calculated.totals,

            formulaRecalculationVerified: true,

            recalculatedCells:
                recalculation.recalculatedCells,

            summaryCells:
                recalculation.summaryCells
        }
    };
}

module.exports = {
    generateFactoryOrderWorkbook,
    readWorkbookEntries,
    patchQuantityCells
};

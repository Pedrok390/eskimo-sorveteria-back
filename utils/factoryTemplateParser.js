const yauzl = require("yauzl");

const {
    SaxesParser
} = require("saxes");

const {
    createHash
} = require("node:crypto");

const path = require("node:path").posix;

// =====================================
// LIMITES DE SEGURANÇA
// =====================================

const MAX_FILE_SIZE = 5 * 1024 * 1024;
const MAX_XML_SIZE = 4 * 1024 * 1024;
const MAX_EXPANDED_SIZE = 32 * 1024 * 1024;

const MAX_ENTRIES = 500;
const MAX_PRODUCTS = 2000;

const SHEET_NAMESPACE =
    "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

const REL_NAMESPACE =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

// =====================================
// ERROS DO IMPORTADOR
// =====================================

function fail(message) {
    throw Object.assign(
        new Error(message),
        {
            statusCode: 400,
            code: "INVALID_FACTORY_TEMPLATE"
        }
    );
}

// =====================================
// EXTRAIR XML DO XLSX
// =====================================

function readWorkbookFiles(buffer) {
    if (
        !Buffer.isBuffer(buffer) ||
        buffer.length === 0 ||
        buffer.length > MAX_FILE_SIZE
    ) {
        fail("Planilha inválida ou superior a 5 MB.");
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

                const files = new Map();
                const seen = new Set();

                let expandedSize = 0;
                let entries = 0;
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
                        resolve(files);
                    }
                });

                zip.on("entry", entry => {
                    if (stopped) return;

                    const name = entry.fileName;

                    entries += 1;
                    expandedSize += entry.uncompressedSize;

                    if (
                        entries > MAX_ENTRIES ||
                        expandedSize > MAX_EXPANDED_SIZE ||
                        seen.has(name)
                    ) {
                        stop(
                            new Error(
                                "Estrutura compactada inválida."
                            )
                        );
                        return;
                    }

                    seen.add(name);

                    // Não aceitar macros, arquivos
                    // incorporados ou conexões externas.

                    if (
                        /vbaProject|externalLinks\/|embeddings\//i
                            .test(name)
                    ) {
                        stop(
                            new Error(
                                "A planilha possui conteúdo não permitido."
                            )
                        );
                        return;
                    }

                    const wanted =
                        name === "[Content_Types].xml" ||
                        name.endsWith(".rels") ||
                        (
                            name.startsWith("xl/") &&
                            name.endsWith(".xml")
                        );

                    if (!wanted) {
                        zip.readEntry();
                        return;
                    }

                    if (
                        entry.uncompressedSize >
                        MAX_XML_SIZE
                    ) {
                        stop(
                            new Error(
                                "Documento XML excede o limite permitido."
                            )
                        );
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

                                if (size > MAX_XML_SIZE) {
                                    stream.destroy();

                                    stop(
                                        new Error(
                                            "Documento XML muito grande."
                                        )
                                    );

                                    return;
                                }

                                chunks.push(chunk);
                            });

                            stream.on("end", () => {
                                if (stopped) return;

                                files.set(
                                    name,
                                    Buffer.concat(chunks)
                                        .toString("utf8")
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
// INTERPRETAR XML SEM EXECUTAR FÓRMULAS
// =====================================

function parseXml(source) {
    if (
        typeof source !== "string" ||
        /<!DOCTYPE|<!ENTITY/i.test(source)
    ) {
        fail("Documento XML não permitido.");
    }

    const parser = new SaxesParser({
        xmlns: true
    });

    const stack = [];
    let root = null;
    let nodes = 0;

    parser.on("error", error => {
        throw error;
    });

    parser.on("opentag", tag => {
        nodes += 1;

        if (
            nodes > 250000 ||
            stack.length > 80
        ) {
            fail("Estrutura XML muito complexa.");
        }

        const node = {
            name: tag.local,
            uri: tag.uri,
            attributes: Object.values(
                tag.attributes
            ),
            text: "",
            children: []
        };

        if (stack.length) {
            stack.at(-1).children.push(node);
        } else {
            root = node;
        }

        stack.push(node);
    });

    function appendText(text) {
        if (stack.length) {
            stack.at(-1).text += text;
        }
    }

    parser.on("text", appendText);
    parser.on("cdata", appendText);

    parser.on("closetag", () => {
        stack.pop();
    });

    parser.write(source).close();

    if (!root) {
        fail("Documento XML vazio.");
    }

    return root;
}

function attr(node, name, uri = "") {
    return node?.attributes.find(
        attribute =>
            attribute.local === name &&
            attribute.uri === uri
    )?.value;
}

function children(node, name) {
    return (
        node?.children || []
    ).filter(child =>
        child.name === name
    );
}

function child(node, name) {
    return children(node, name)[0];
}

function readXml(files, filename) {
    const source = files.get(filename);

    if (!source) {
        fail(`Documento ausente: ${filename}`);
    }

    return parseXml(source);
}

function normalizeText(value) {
    return String(value ?? "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .toUpperCase();
}

// =====================================
// IDENTIFICAR ABAS DO WORKBOOK
// =====================================

function getWorkbookSheets(files) {
    const workbook = readXml(
        files,
        "xl/workbook.xml"
    );

    if (
        workbook.name !== "workbook" ||
        workbook.uri !== SHEET_NAMESPACE
    ) {
        fail("Formato de workbook não reconhecido.");
    }

    const relationships = readXml(
        files,
        "xl/_rels/workbook.xml.rels"
    );

    const relations = new Map();

    for (
        const relation
        of children(relationships, "Relationship")
    ) {
        const id = attr(relation, "Id");
        const target = attr(relation, "Target");
        const type = attr(relation, "Type");

        if (
            attr(relation, "TargetMode") ===
                "External"
        ) {
            fail("Conexões externas não permitidas.");
        }

        if (!id || !target) {
            fail("Referência de workbook inválida.");
        }

        const filename = target.startsWith("/")
            ? path.normalize(target.slice(1))
            : path.normalize(
                path.join("xl", target)
            );

        relations.set(id, {
            filename,
            type
        });
    }

    const sheets = new Map();

    for (
        const sheet
        of children(
            child(workbook, "sheets"),
            "sheet"
        )
    ) {
        const name = attr(sheet, "name");

        const id = attr(
            sheet,
            "id",
            REL_NAMESPACE
        );

        const relation = relations.get(id);

        if (
            !name ||
            !relation ||
            !relation.type?.endsWith("/worksheet") ||
            !/^xl\/worksheets\/[^/]+\.xml$/
                .test(relation.filename)
        ) {
            fail("Aba inválida no workbook.");
        }

        const key = normalizeText(name);

        if (sheets.has(key)) {
            fail("Abas duplicadas.");
        }

        sheets.set(key, {
            name,
            filename: relation.filename
        });
    }

    return sheets;
}

// =====================================
// TEXTOS COMPARTILHADOS DO EXCEL
// =====================================

function readRichText(node) {
    return (node?.children || [])
        .map(element => {
            if (element.name === "t") {
                return element.text;
            }

            if (element.name === "r") {
                return child(element, "t")?.text || "";
            }

            return "";
        })
        .join("");
}

function getSharedStrings(files) {
    if (
        !files.has("xl/sharedStrings.xml")
    ) {
        return [];
    }

    const root = readXml(
        files,
        "xl/sharedStrings.xml"
    );

    return children(root, "si")
        .map(readRichText);
}

// =====================================
// LER CÉLULAS E FÓRMULAS
// =====================================

function readWorksheet(
    files,
    filename,
    sharedStrings
) {
    const root = readXml(files, filename);

    if (
        root.name !== "worksheet" ||
        root.uri !== SHEET_NAMESPACE
    ) {
        fail("Aba de Excel inválida.");
    }

    const cells = new Map();

    for (
        const row
        of children(
            child(root, "sheetData"),
            "row"
        )
    ) {
        for (
            const cell
            of children(row, "c")
        ) {
            const address = attr(cell, "r");

            if (
                !address ||
                !/^[A-Z]{1,3}[1-9]\d*$/
                    .test(address) ||
                cells.has(address)
            ) {
                fail("Endereço de célula inválido.");
            }

            const type = attr(cell, "t");

            const valueNode = child(cell, "v");
            const formulaNode = child(cell, "f");

            let value = valueNode?.text ?? null;

            if (type === "s") {
                const index = Number(value);

                if (
                    value === null ||
                    !Number.isSafeInteger(index) ||
                    index < 0 ||
                    index >= sharedStrings.length
                ) {
                    fail("Referência de texto inválida.");
                }

                value = sharedStrings[index];

            } else if (type === "inlineStr") {
                value = readRichText(
                    child(cell, "is")
                );

            } else if (
                value !== null &&
                (!type || type === "n")
            ) {
                if (
                    value.trim() === "" ||
                    !Number.isFinite(Number(value))
                ) {
                    fail("Valor numérico inválido.");
                }

                value = Number(value);
            }

            cells.set(address, {
                address,
                value,
                type: type || "n",

                formula:
                    formulaNode?.text || null,

                hasFormula:
                    Boolean(formulaNode),

                sharedFormula:
                    attr(formulaNode, "si") || null
            });
        }
    }

    const editableRanges = children(
        child(root, "protectedRanges"),
        "protectedRange"
    ).flatMap(range =>
        String(attr(range, "sqref") || "")
            .split(/\s+/)
            .filter(Boolean)
    );

    const protection =
        child(root, "sheetProtection");

    const protectedSheet = Boolean(
        protection &&
        ["1", "true"].includes(
            attr(protection, "sheet")
        )
    );

    return {
        cells,
        editableRanges,
        protectedSheet
    };
}

// =====================================
// INTERVALOS DO EXCEL
// =====================================

function parseAddress(address) {
    const match =
        /^\$?([A-Z]{1,3})\$?([1-9]\d*)$/i
            .exec(address);

    if (!match) {
        fail(`Endereço inválido: ${address}`);
    }

    let column = 0;

    for (const letter of match[1].toUpperCase()) {
        column =
            column * 26 +
            letter.charCodeAt(0) - 64;
    }

    const row = Number(match[2]);

    if (
        column > 16384 ||
        row > 1048576
    ) {
        fail("Endereço fora dos limites do Excel.");
    }

    return { column, row };
}

function insideRange(address, range) {
    const point = parseAddress(address);

    const endpoints = range.split(":");

    if (endpoints.length > 2) {
        fail("Intervalo de células inválido.");
    }

    const first = parseAddress(endpoints[0]);

    const last = parseAddress(
        endpoints[1] || endpoints[0]
    );

    return (
        point.column >= Math.min(
            first.column, last.column
        ) &&
        point.column <= Math.max(
            first.column, last.column
        ) &&
        point.row >= Math.min(
            first.row, last.row
        ) &&
        point.row <= Math.max(
            first.row, last.row
        )
    );
}

function canFillCell(sheet, address) {
    if (!sheet.protectedSheet) {
        return true;
    }

    return sheet.editableRanges.some(
        range => insideRange(address, range)
    );
}

// =====================================
// INTERPRETAR FÓRMULAS DOS PRODUTOS
// =====================================

function readConfigurationReference(
    cell,
    quantityAddress,
    configurationName
) {
    if (!cell?.formula) {
        fail(
            `Fórmula ausente em ${cell?.address || "célula"}.`
        );
    }

    const match = /^\$?([A-Z]+)\$?(\d+)\s*\*\s*(?:'([^']+)'|([^!]+))!\s*(\$?[A-Z]+\$?\d+)$/i
        .exec(cell.formula.trim());

    if (!match) {
        fail(
            `Fórmula não reconhecida em ${cell.address}.`
        );
    }

    const inputAddress =
        `${match[1]}${match[2]}`
            .toUpperCase();

    const sheetName =
        match[3] || match[4];

    if (
        inputAddress !== quantityAddress ||
        normalizeText(sheetName) !==
            normalizeText(configurationName)
    ) {
        fail(
            `Referência inesperada em ${cell.address}.`
        );
    }

    return match[5]
        .replace(/\$/g, "")
        .toUpperCase();
}

function readNumber(cells, address) {
    const cell = cells.get(address);

    if (
        !cell ||
        cell.type !== "n" ||
        typeof cell.value !== "number" ||
        !Number.isFinite(cell.value)
    ) {
        fail(`Valor numérico inválido em ${address}.`);
    }

    return cell.value;
}

function toCents(value) {
    const cents = Math.round(value * 100);

    if (
        !Number.isSafeInteger(cents) ||
        cents <= 0 ||
        Math.abs(value * 100 - cents) > 0.00001
    ) {
        fail("Preço por engradado inválido.");
    }

    return cents;
}

// =====================================
// CONFERIR PREÇO DE CONFIGURAÇÃO
// =====================================

function readConfigurationPrice(
    configuration,
    address
) {
    const cell =
        configuration.cells.get(address);

    const value = readNumber(
        configuration.cells,
        address
    );

    const match =
        /^(H|N)(\d+)$/.exec(address);

    if (!match || !cell.hasFormula) {
        fail(
            `Estrutura de preço não reconhecida: ${address}`
        );
    }

    const row = match[2];

    const unitColumn =
        match[1] === "H" ? "D" : "L";

    const amountColumn =
        match[1] === "H" ? "F" : "M";

    const unitPrice = readNumber(
        configuration.cells,
        `${unitColumn}${row}`
    );

    const quantity = readNumber(
        configuration.cells,
        `${amountColumn}${row}`
    );

    // Conferir o valor armazenado no XML
    // com o cálculo esperado da configuração.

    if (
        Math.abs(
            value - unitPrice * quantity
        ) > 0.00001
    ) {
        fail(
            `Preço desatualizado em CONFIGURAÇÃO!${address}.`
        );
    }

    return toCents(value);
}

// =====================================
// IDENTIFICAR PRODUTOS DA ABA PEDIDO
// =====================================

function findHeaderRow(sheet, block) {
    const rows = [];

    for (const cell of sheet.cells.values()) {
        if (
            !cell.address.startsWith(
                block.quantity
            ) ||
            !/^\d+$/.test(
                cell.address.slice(
                    block.quantity.length
                )
            ) ||
            normalizeText(cell.value) !== "ENG"
        ) {
            continue;
        }

        const row = Number(
            cell.address.slice(
                block.quantity.length
            )
        );

        const codeHeader = normalizeText(
            sheet.cells.get(
                `${block.code}${row}`
            )?.value
        );

        const unitsHeader = normalizeText(
            sheet.cells.get(
                `${block.units}${row}`
            )?.value
        );

        if (
            ["COD.", "COD", "CODIGO"]
                .includes(codeHeader) &&
            unitsHeader === "QTD. UN."
        ) {
            rows.push(row);
        }
    }

    if (rows.length !== 1) {
        fail(
            "Cabeçalho de produtos não reconhecido."
        );
    }

    return rows[0];
}

function extractProducts(
    order,
    configuration,
    configurationName
) {
    const blocks = [
        {
            quantity: "C",
            code: "D",
            units: "E",
            description: "F",
            price: "G"
        },
        {
            quantity: "I",
            code: "J",
            units: "K",
            description: "L",
            price: "M"
        }
    ];

    const products = [];
    const codes = new Set();

    const rows = [
        ...new Set(
            Array.from(
                order.cells.keys()
            ).map(address =>
                Number(
                    address.match(/\d+$/)[0]
                )
            )
        )
    ].sort((a, b) => a - b);

    for (const block of blocks) {
        const header = findHeaderRow(
            order,
            block
        );

        for (const row of rows) {
            if (row <= header) continue;

            const addresses = {
                quantity: `${block.quantity}${row}`,
                code: `${block.code}${row}`,
                units: `${block.units}${row}`,
                description: `${block.description}${row}`,
                price: `${block.price}${row}`
            };

            const codeCell =
                order.cells.get(addresses.code);

            const rawCode =
                codeCell?.value;

            if (
                rawCode === null ||
                rawCode === undefined ||
                String(rawCode).trim() === ""
            ) {
                // Não ignorar uma possível linha
                // de produto com código ausente.

                const unitFormula =
                    order.cells.get(addresses.units);

                const priceFormula =
                    order.cells.get(addresses.price);

                if (
                    unitFormula?.hasFormula ||
                    priceFormula?.hasFormula
                ) {
                    fail(
                        `Produto sem código na linha ${row}.`
                    );
                }

                continue;
            }

            const code = String(rawCode).trim();

            const description = String(
                order.cells.get(
                    addresses.description
                )?.value ?? ""
            ).trim();

            if (
                !/^\d{1,20}$/.test(code) ||
                codeCell.hasFormula ||
                !description ||
                codes.has(code)
            ) {
                fail(
                    `Produto inválido ou duplicado: ${code}.`
                );
            }

            const quantityCell =
                order.cells.get(addresses.quantity);

            if (
                !quantityCell ||
                quantityCell.hasFormula
            ) {
                fail(
                    `Campo de engradados inválido: ${addresses.quantity}.`
                );
            }

            const unitsCell =
                order.cells.get(addresses.units);

            const priceCell =
                order.cells.get(addresses.price);

            const unitsReference =
                readConfigurationReference(
                    unitsCell,
                    addresses.quantity,
                    configurationName
                );

            const priceReference =
                readConfigurationReference(
                    priceCell,
                    addresses.quantity,
                    configurationName
                );

            const unitsPerCrate = readNumber(
                configuration.cells,
                unitsReference
            );

            if (
                !Number.isSafeInteger(unitsPerCrate) ||
                unitsPerCrate <= 0
            ) {
                fail(
                    `Quantidade por engradado inválida: ${code}.`
                );
            }

            const grossCratePriceInCents =
                readConfigurationPrice(
                    configuration,
                    priceReference
                );

            const soldOut =
                /\bESGOTADO\b/.test(
                    normalizeText(description)
                );

            const editable =
                canFillCell(
                    order,
                    addresses.quantity
                );

            const rawQuantity =
                quantityCell.value;

            if (
                rawQuantity !== null &&
                rawQuantity !== "" &&
                rawQuantity !== 0
            ) {
                fail(
                    "Importe um modelo vazio, " +
                    "sem quantidades de pedidos anteriores."
                );
            }

            codes.add(code);

            products.push({
                factoryCode: code,

                description,

                row,

                block: block.quantity,

                unitsPerCrate,

                grossCratePriceInCents,

                soldOut,

                editable,

                available:
                    editable && !soldOut,

                cells: addresses,

                formulas: {
                    units: unitsCell.formula,
                    price: priceCell.formula
                },

                configurationReferences: {
                    units: unitsReference,
                    price: priceReference
                }
            });

            if (products.length > MAX_PRODUCTS) {
                fail("Limite de produtos excedido.");
            }
        }
    }

    if (products.length === 0) {
        fail("Nenhum produto identificado.");
    }

    return products;
}

// =====================================
// EXTRAIR GRUPOS DE DESCONTO
// =====================================

function parseSumRanges(formula) {
    const match =
        /^SUM\(([^()]+)\)$/i.exec(
            String(formula || "")
                .replace(/\s+/g, "")
        );

    if (!match) {
        fail("Fórmula de total não reconhecida.");
    }

    const ranges = match[1]
        .split(",")
        .map(value =>
            value.replace(/\$/g, "")
        );

    // Validar todos os intervalos.

    for (const range of ranges) {
        insideRange("A1", range);
    }

    return ranges;
}

function extractDiscounts(order, products) {
    const rates = [
        readNumber(order.cells, "E4"),
        readNumber(order.cells, "E5")
    ];

    if (
        rates.some(rate =>
            rate < 0 || rate > 1
        )
    ) {
        fail("Percentual de desconto inválido.");
    }

    const discountGroups = [];

    for (
        const cell
        of order.cells.values()
    ) {
        const label =
            normalizeText(cell.value);

        const match =
            /^VALOR \(COM DESCONTO\) - (\d+(?:[.,]\d+)?)%$/
                .exec(label);

        if (!match) continue;

        const rate =
            Number(
                match[1].replace(",", ".")
            ) / 100;

        if (
            !rates.some(value =>
                Math.abs(value - rate) < 0.000001
            )
        ) {
            fail(
                "Grupo de desconto incompatível com o modelo."
            );
        }

        const row =
            Number(cell.address.match(/\d+$/)[0]);

        const totalCell =
            order.cells.get(`L${row}`);

        const ranges =
            parseSumRanges(totalCell?.formula);

        discountGroups.push({
            rate,
            label: cell.value,
            totalCell: totalCell.address,
            formula: totalCell.formula,
            ranges
        });
    }

    if (!discountGroups.length) {
        fail("Grupos de desconto não identificados.");
    }

    for (const product of products) {
        const matches = discountGroups.filter(
            group => group.ranges.some(
                range => insideRange(
                    product.cells.price,
                    range
                )
            )
        );

        if (matches.length > 1) {
            fail(
                `Produto em mais de um grupo de desconto: ${product.factoryCode}`
            );
        }

        product.discountRate =
            matches.length === 1
                ? matches[0].rate
                : null;
    }

    return {
        rates,
        groups: discountGroups,

        unclassifiedProducts:
            products.filter(
                product =>
                    product.discountRate === null
            ).length
    };
}

// =====================================
// IMPORTADOR PRINCIPAL
// =====================================

async function parseFactoryTemplate(buffer) {
    const files =
        await readWorkbookFiles(buffer);

    // Rejeitar referências externas em
    // todos os documentos de relacionamento.

    for (const [filename, source] of files) {
        if (!filename.endsWith(".rels")) {
            continue;
        }

        const root = parseXml(source);

        for (
            const relation
            of children(root, "Relationship")
        ) {
            if (
                attr(relation, "TargetMode") ===
                    "External"
            ) {
                fail(
                    "Relacionamento externo não permitido."
                );
            }
        }
    }

    const sheets = getWorkbookSheets(files);

    const orderInfo =
        sheets.get("PEDIDO");

    const configurationInfo =
        sheets.get("CONFIGURACAO");

    if (!orderInfo || !configurationInfo) {
        fail(
            "As abas PEDIDO e CONFIGURAÇÃO são obrigatórias."
        );
    }

    const sharedStrings =
        getSharedStrings(files);

    const order = readWorksheet(
        files,
        orderInfo.filename,
        sharedStrings
    );

    const configuration = readWorksheet(
        files,
        configurationInfo.filename,
        sharedStrings
    );

    const products = extractProducts(
        order,
        configuration,
        configurationInfo.name
    );

    const discounts =
        extractDiscounts(order, products);

    const availableProducts =
        products.filter(
            product => product.available
        ).length;

    return {
        parserVersion: 1,

        sha256: createHash("sha256")
            .update(buffer)
            .digest("hex"),

        format: "eskimo-factory-order",

        worksheets: {
            order: orderInfo,
            configuration: configurationInfo
        },

        protectedSheet:
            order.protectedSheet,

        editableRanges:
            order.editableRanges,

        discounts,

        summary: {
            totalProducts: products.length,

            availableProducts,

            unavailableProducts:
                products.length -
                availableProducts,

            soldOutProducts:
                products.filter(
                    product => product.soldOut
                ).length,

            unclassifiedDiscountProducts:
                discounts.unclassifiedProducts
        },

        products
    };
}


// Leitura do cabecalho do modelo Eskimo, sem alterar o importador de produtos.
function readFactoryOrderHeaderLayout(entries, filename) {
    const files = new Map();
    for (const name of [filename, "xl/sharedStrings.xml", "xl/workbook.xml", "xl/styles.xml"]) {
        if (entries.has(name)) files.set(name, entries.get(name).toString("utf8"));
    }
    const sheet = readWorksheet(files, filename, getSharedStrings(files));
    const root = readXml(files, filename);
    const merges = new Set(children(child(root, "mergeCells"), "mergeCell").map(node => attr(node, "ref")));
    const workbook = readXml(files, "xl/workbook.xml");
    const date1904 = ["1", "true"].includes(attr(child(workbook, "workbookPr"), "date1904"));
    const dateCell = children(child(root, "sheetData"), "row")
        .flatMap(row => children(row, "c"))
        .find(cell => attr(cell, "r") === "D3");
    const styles = readXml(files, "xl/styles.xml");
    const dateStyle = children(child(styles, "cellXfs"), "xf")[Number(attr(dateCell, "s") || "0")];
    return {
        cells: sheet.cells,
        merges,
        date1904,
        dateNumberFormat: attr(dateStyle, "numFmtId"),
        canEdit: address => canFillCell(sheet, address)
    };
}

module.exports = {
    parseFactoryTemplate,
    readFactoryOrderHeaderLayout
};

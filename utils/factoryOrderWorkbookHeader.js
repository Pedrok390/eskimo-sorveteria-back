'use strict';

const { readFactoryOrderHeaderLayout } = require("./factoryTemplateParser");

// Enderecos confirmados no modelo oficial T11A. Nao contem dados de unidades.
const FIELDS = Object.freeze([
    { key: "date",      label: "DATA",        at: "C3", cell: "D3", merge: "D3:E3" },
    { key: "legalName", label: "RAZAO SOCIAL", at: "C6", cell: "E6", merge: "E6:G6", labelMerge: "C6:D6" },
    { key: "taxId",    label: "CPF/CNPJ",     at: "I6", cell: "K6", merge: "K6:M6", labelMerge: "I6:J6" },
    { key: "address",  label: "ENDERECO",     at: "C7", cell: "E7", merge: "E7:G7", labelMerge: "C7:D7" },
    { key: "city",     label: "CIDADE",       at: "I7", cell: "K7", merge: "K7:M7", labelMerge: "I7:J7" }
]);

function fail(message) {
    throw Object.assign(new Error(message), {
        statusCode: 409,
        code: "INVALID_FACTORY_ORDER_HEADER"
    });
}

function normalizeLabel(value) {
    return String(value ?? "").normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "").replace(/:/g, "")
        .replace(/\s+/g, " ").trim().toUpperCase();
}

function required(value, label) {
    if (typeof value !== "string" || !value.trim() || value.length > 500 ||
        /[\u0000-\u001f\u007f\ufffe\uffff]|_x[0-9a-f]{4}_/i.test(value)) {
        fail("Cadastro fiscal ou cabecalho invalido: " + label + ". Confira os dados da unidade.");
    }
    return value.trim();
}

function dateSerial(date, date1904) {
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) fail("Data do pedido invalida.");
    const time = Date.parse(date + "T00:00:00Z");
    if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== date || date < "1904-01-01") {
        fail("Data do pedido invalida.");
    }
    const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
    return (time - base) / 86400000;
}

function validateHeader(header) {
    if (!header || typeof header !== "object") fail("Cabecalho fiscal ausente.");
    dateSerial(header.date, false);
    const taxId = required(header.taxId, "CNPJ");
    if (!/^[A-Z0-9]{2}\.[A-Z0-9]{3}\.[A-Z0-9]{3}\/[A-Z0-9]{4}-[0-9]{2}$/.test(taxId)) fail("CNPJ invalido no cadastro fiscal.");
    return {
        date: header.date,
        legalName: required(header.legalName, "razao social"),
        taxId,
        address: required(header.address, "endereco"),
        city: required(header.city, "cidade")
    };
}

function buildFactoryOrderHeader(order, fiscal) {
    if (!order?.createdAt || !fiscal) fail("Complete o cadastro fiscal da unidade antes de gerar a planilha.");
    const created = new Date(order.createdAt);
    if (!Number.isFinite(created.getTime())) fail("Data de criacao do pedido invalida.");
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: process.env.BUSINESS_TIME_ZONE || "America/Sao_Paulo",
        year: "numeric", month: "2-digit", day: "2-digit"
    }).formatToParts(created);
    const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
    const cnpj = required(fiscal.cnpj, "CNPJ").toUpperCase();
    if (!/^[A-Z0-9]{12}[0-9]{2}$/.test(cnpj)) fail("CNPJ invalido no cadastro fiscal.");
    const a = fiscal.address || {};
    const zip = required(a.zipCode, "CEP");
    if (!/^\d{8}$/.test(zip)) fail("CEP invalido no cadastro fiscal.");
    const address = [
        required(a.street, "rua") + ", " + required(a.number, "numero"),
        a.complement ? required(a.complement, "complemento") : "",
        required(a.neighborhood, "bairro"),
        "CEP " + zip.slice(0, 5) + "-" + zip.slice(5)
    ].filter(Boolean).join(" - ");
    return validateHeader({
        date: values.year + "-" + values.month + "-" + values.day,
        legalName: fiscal.legalName,
        taxId: cnpj.slice(0, 2) + "." + cnpj.slice(2, 5) + "." + cnpj.slice(5, 8) + "/" + cnpj.slice(8, 12) + "-" + cnpj.slice(12),
        address,
        city: a.city
    });
}

async function loadFactoryOrderHeader(order) {
    // Pedidos novos enviados guardam os dados usados no envio. Downloads futuros
    // reaproveitam esse snapshot; pedidos antigos usam o cadastro fiscal atual.
    const saved = order?.emailDispatch?.snapshot?.workbookHeader;
    if (saved !== undefined) return validateHeader(saved);
    if (!order?.store) fail("Unidade do pedido invalida.");
    const FiscalSettings = require("../models/fiscalSettings");
    const fiscal = await FiscalSettings.findOne({ store: order.store })
        .select("legalName cnpj address").lean();
    return buildFactoryOrderHeader(order, fiscal);
}

function escapeXml(text) {
    return text.replace(/&/g, "&amp;").replace(/</g, "&lt;")
        .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

function applyBrazilianDateFormat(entries, filename, xml) {
    const original = entries.get("xl/styles.xml");
    if (!original) fail("Estilos da planilha ausentes.");
    let styles = original.toString("utf8");
    const attrPattern = name => new RegExp("(?:^|\\s)" + name + "\\s*=\\s*([\"'])(.*?)\\1");
    const get = (attrs, name) => attrPattern(name).exec(attrs)?.[2];
    const set = (attrs, name, value) => {
        const pattern = attrPattern(name);
        return pattern.test(attrs)
            ? attrs.replace(pattern, " " + name + '="' + value + '"')
            : attrs + " " + name + '="' + value + '"';
    };
    const cells = [...xml.matchAll(/<c(?=[\s/>])([^<>]*?)(?:\/>|>([\s\S]*?)<\/c\s*>)/g)]
        .filter(match => get(match[1], "r") === "D3");
    if (cells.length !== 1 || !/^\s*<v>\d+<\/v>\s*$/.test(cells[0][2] || "")) {
        fail("Data numerica D3 nao localizada.");
    }
    const oldIndex = Number(get(cells[0][1], "s"));
    const used = new Set([...styles.matchAll(/\bnumFmtId\s*=\s*["'](\d+)["']/g)].map(m => Number(m[1])));
    let formatId = 164;
    while (used.has(formatId)) formatId++;
    if (formatId > 65535) fail("Limite de formatos da planilha.");
    const newFormat = '<numFmt numFmtId="' + formatId + '" formatCode="dd/mm/yyyy"/>';
    const formats = [...styles.matchAll(/<numFmts\b([^<>]*?)>([\s\S]*?)<\/numFmts\s*>/g)];
    if (formats.length === 1) {
        const [full, attrs, body] = formats[0];
        const count = [...body.matchAll(/<numFmt(?=[\s/>])/g)].length;
        if (Number(get(attrs, "count")) !== count) fail("Contagem de formatos invalida.");
        styles = styles.replace(full, () => '<numFmts' + set(attrs, "count", count + 1) + '>' + body + newFormat + '</numFmts>');
    } else if (formats.length === 0 && !/<numFmts\b/.test(styles)) {
        const roots = [...styles.matchAll(/<styleSheet\b[^<>]*>/g)];
        if (roots.length !== 1) fail("Estrutura de estilos invalida.");
        styles = styles.replace(roots[0][0], () => roots[0][0] + '<numFmts count="1">' + newFormat + '</numFmts>');
    } else fail("Estrutura de formatos nao suportada.");
    const xfs = [...styles.matchAll(/<cellXfs\b([^<>]*?)>([\s\S]*?)<\/cellXfs\s*>/g)];
    if (xfs.length !== 1) fail("Estilos de celulas nao localizados.");
    const [full, attrs, body] = xfs[0];
    const stylesList = [...body.matchAll(/<xf(?=[\s/>])([^<>]*?)(?:\/>|>[\s\S]*?<\/xf\s*>)/g)];
    if (Number(get(attrs, "count")) !== stylesList.length || !Number.isInteger(oldIndex) || oldIndex < 0 || !stylesList[oldIndex]) {
        fail("Indice de estilo D3 invalido.");
    }
    const old = stylesList[oldIndex];
    if (get(old[1], "numFmtId") !== "14") fail("Formato original D3 inesperado.");
    const newAttrs = set(set(old[1], "numFmtId", formatId), "applyNumberFormat", 1);
    const clone = "<xf" + newAttrs + old[0].slice(3 + old[1].length);
    const newIndex = stylesList.length;
    styles = styles.replace(full, () => '<cellXfs' + set(attrs, "count", newIndex + 1) + '>' + body + clone + '</cellXfs>');
    const cell = cells[0];
    const newCell = '<c' + set(cell[1], "s", newIndex) + cell[0].slice(2 + cell[1].length);
    const output = xml.slice(0, cell.index) + newCell + xml.slice(cell.index + cell[0].length);
    const verify = new Map(entries);
    verify.set(filename, Buffer.from(output, "utf8"));
    verify.set("xl/styles.xml", Buffer.from(styles, "utf8"));
    const layout = readFactoryOrderHeaderLayout(verify, filename);
    if (layout.dateNumberFormat !== String(formatId) || layout.cells.get("D3")?.value !== Number(cell[2].match(/\d+/)[0])) {
        fail("Falha na verificacao do formato brasileiro.");
    }
    return { xml: output, stylesXml: styles };
}

function patchFactoryOrderHeader(entries, filename, header) {
    const data = validateHeader(header);
    const layout = readFactoryOrderHeaderLayout(entries, filename);
    if (layout.dateNumberFormat !== "14") fail("Formato da data D3 mudou. Revise o modelo Eskimo.");
    const values = new Map();
    for (const field of FIELDS) {
        const label = layout.cells.get(field.at);
        const target = layout.cells.get(field.cell);
        if (!label || label.hasFormula || normalizeLabel(label.value) !== field.label ||
            !layout.merges.has(field.merge) ||
            (field.labelMerge && !layout.merges.has(field.labelMerge)) ||
            !target || target.hasFormula || target.type !== "n" ||
            (target.value !== null && target.value !== "") || !layout.canEdit(field.cell)) {
            fail("Estrutura do cabecalho mudou em " + field.cell + ". Revise o modelo Eskimo.");
        }
        values.set(field.cell, field.key === "date" ? dateSerial(data.date, layout.date1904) : data[field.key]);
    }
    const xml = entries.get(filename).toString("utf8");
    if (/<!--|<!\[CDATA\[|<!DOCTYPE|<!ENTITY/i.test(xml)) fail("XML do cabecalho nao suportado.");
    let sheetCount = 0;
    const changed = new Set();
    const patched = xml.replace(/(<sheetData(?:\s[^<>]*)?>)([\s\S]*?)(<\/sheetData\s*>)/g,
        (full, start, body, end) => {
            sheetCount++;
            const result = body.replace(/<c(?=[\s/>])([^<>]*?)(?:\/>|>([\s\S]*?)<\/c\s*>)/g,
                (cellXml, attributes, oldBody) => {
                    const match = /(?:^|\s)r\s*=\s*(?:"([^"]+)"|'([^']+)')/.exec(attributes);
                    const address = match && (match[1] || match[2]);
                    if (!values.has(address)) return cellXml;
                    if (changed.has(address) || !/^\s*(?:<v>\s*<\/v>|<v\s*\/>)?\s*$/.test(oldBody || "")) {
                        fail("Celula do cabecalho nao esta vazia: " + address);
                    }
                    const attrs = attributes.replace(/\s+t\s*=\s*(?:"[^"]*"|'[^']*')/g, "");
                    const value = values.get(address);
                    changed.add(address);
                    return typeof value === "number"
                        ? "<c" + attrs + "><v>" + value + "</v></c>"
                        : "<c" + attrs + ' t="inlineStr"><is><t xml:space="preserve">' + escapeXml(value) + "</t></is></c>";
                });
            return start + result + end;
        });
    if (sheetCount !== 1 || changed.size !== FIELDS.length) fail("Nem todos os campos do cabecalho foram preenchidos.");
    // Reinterpretar o XML antes de devolver a planilha; conferir cada valor.
    const result = new Map(entries);
    result.set(filename, Buffer.from(patched, "utf8"));
    const after = readFactoryOrderHeaderLayout(result, filename);
    for (const [address, value] of values) {
        const cell = after.cells.get(address);
        if (!cell || cell.hasFormula || cell.value !== value || cell.type !== (typeof value === "number" ? "n" : "inlineStr")) {
            fail("Falha na verificacao do cabecalho: " + address);
        }
    }
    if (after.dateNumberFormat !== layout.dateNumberFormat || after.merges.size !== layout.merges.size ||
        [...layout.merges].some(merge => !after.merges.has(merge))) fail("Estilos ou mesclagens alterados.");
    const formatted = applyBrazilianDateFormat(entries, filename, patched);
    return { ...formatted, changedCells: [...changed] };
}

module.exports = { buildFactoryOrderHeader, loadFactoryOrderHeader, patchFactoryOrderHeader };

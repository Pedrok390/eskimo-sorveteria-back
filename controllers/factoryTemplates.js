const {
    createHash
} = require("node:crypto");

const FactoryTemplate = require(
    "../models/factoryTemplates"
);

const {
    parseFactoryTemplate
} = require("../utils/factoryTemplateParser");

const {
    generateFactoryTemplateXml
} = require("../utils/factoryTemplateXml");

const MAX_FILE_SIZE =
    5 * 1024 * 1024;

const Supplier = require("../models/suppliers");

const {
    compareFactoryTemplates,
    createReviewToken
} = require("../utils/factoryTemplateComparison");

const MAX_DOCUMENT_CONTENT =
    12 * 1024 * 1024;

// =====================================
// FUNCOES AUXILIARES
// =====================================

function sha256(content) {
    return createHash("sha256")
        .update(content)
        .digest("hex");
}

function validId(value) {
    return (
        typeof value === "string" &&
        /^[a-f0-9]{24}$/i.test(value)
    );
}

function requireAccess(req) {
    if (
        !req.store?._id ||
        !req.supplier?._id ||
        !req.currentUser?._id ||
        req.currentUser.role !== "owner" ||
        req.supplier.type !== "factory" ||
        String(req.supplier.store) !==
            String(req.store._id)
    ) {
        throw Object.assign(
            new Error("Operacao nao autorizada."),
            { statusCode: 403 }
        );
    }
}

function scope(req) {
    requireAccess(req);

    return {
        store: req.store._id,
        supplier: req.supplier._id
    };
}

function handleError(error, res, next) {
    if (
        [400, 403, 404, 409, 413].includes(
            error.statusCode
        )
    ) {
        return res.status(error.statusCode).send({
            message: error.message
        });
    }

    return next(error);
}

// =====================================
// SERIALIZAR MODELO
// =====================================

function serialize(req, record, includeProducts = false) {

    const state =
        req.supplier?.factoryTemplateState;

    const activation = (state?.history || [])
        .find(entry =>
            String(entry.template) === String(record._id)
        );

    const isActive =
        state?.activeTemplateId &&
        String(state.activeTemplateId) === String(record._id);

    const status = isActive
        ? "active"
        : activation
            ? "archived"
            : record.status;
    const result = {
        _id: String(record._id),

        storeId: String(record.store),

        supplierId: String(record.supplier),

        version: record.version,

        status,

        originalFilename:
            record.originalFilename,

        sha256: record.sha256,

        xmlSha256: record.xmlSha256,

        fileSize: record.fileSize,

        xmlSize: record.xmlSize,

        parserVersion:
            record.metadata.parserVersion,

        summary:
            record.metadata.summary,

        importedBy:
            String(record.importedBy),

        importedAt:
            record.createdAt,

        activatedAt:
            activation?.activatedAt || record.activatedAt || null
    };

    if (includeProducts) {
        result.metadata = record.metadata;
    }

    return result;
}

// =====================================
// GARANTIR INDICES
// =====================================

let indexesPromise;

function ensureIndexes() {
    if (!indexesPromise) {
        indexesPromise =
            FactoryTemplate.createIndexes()
                .catch(error => {
                    indexesPromise = null;
                    throw error;
                });
    }

    return indexesPromise;
}

// =====================================
// IMPORTAR NOVO MODELO
// =====================================

module.exports.importFactoryTemplate =
    async (req, res, next) => {
        try {
            res.set("Cache-Control", "no-store");

            const filter = scope(req);

            if (!req.supplier.active) {
                return res.status(409).send({
                    message: "Fornecedor inativo."
                });
            }

            if (
                !Buffer.isBuffer(req.file?.buffer) ||
                req.file.buffer.length === 0
            ) {
                return res.status(400).send({
                    message: "Selecione a planilha Excel."
                });
            }

            const buffer = req.file.buffer;

            if (buffer.length > MAX_FILE_SIZE) {
                return res.status(413).send({
                    message: "Planilha superior a 5 MB."
                });
            }

            const filename = String(
                req.file.originalname || ""
            )
                .replace(/[\\/\u0000-\u001f\u007f]/g, "_")
                .trim();

            if (
                !/\.xlsx$/i.test(filename) ||
                filename.length > 255
            ) {
                return res.status(400).send({
                    message: "Arquivo Excel invalido."
                });
            }

            const hash = sha256(buffer);

            await ensureIndexes();

            // =====================================
            // VERIFICAR DUPLICIDADE
            // =====================================

            const existing =
                await FactoryTemplate.findOne({
                    ...filter,
                    sha256: hash
                }).lean();

            if (existing) {
                return res.status(200).send({
                    message:
                        "Este modelo ja foi importado.",

                    duplicate: true,

                    template:
                        serialize(req, existing)
                });
            }

            // =====================================
            // INTERPRETAR PLANILHA
            // =====================================

            let parsed;

            try {
                parsed =
                    await parseFactoryTemplate(buffer);

            } catch (error) {
                return res.status(400).send({
                    code: "INVALID_FACTORY_TEMPLATE",

                    message:
                        error.code === "INVALID_FACTORY_TEMPLATE"
                            ? error.message
                            : "Nao foi possivel interpretar a planilha."
                });
            }

            if (
                parsed.sha256 !== hash ||
                parsed.summary.unclassifiedDiscountProducts !== 0
            ) {
                return res.status(400).send({
                    message:
                        "Modelo possui informacoes ou descontos inconsistentes."
                });
            }

            // =====================================
            // GERAR XML
            // =====================================

            let xml;

            try {
                xml =
                    generateFactoryTemplateXml(
                        parsed
                    );

            } catch {
                return res.status(400).send({
                    message:
                        "Nao foi possivel gerar o XML."
                });
            }

            const xmlSize =
                Buffer.byteLength(xml, "utf8");

            const metadataSize =
                Buffer.byteLength(
                    JSON.stringify(parsed),
                    "utf8"
                );

            if (
                buffer.length +
                xmlSize +
                metadataSize >
                MAX_DOCUMENT_CONTENT
            ) {
                return res.status(413).send({
                    message:
                        "Modelo excede o limite de armazenamento."
                });
            }

            // =====================================
            // CRIAR VERSAO
            // =====================================

            for (
                let attempt = 0;
                attempt < 5;
                attempt++
            ) {
                const latest =
                    await FactoryTemplate.findOne(
                        filter
                    )
                        .sort({ version: -1 })
                        .select("version")
                        .lean();

                const version =
                    (latest?.version || 0) + 1;

                try {
                    const record =
                        await FactoryTemplate.create({
                            ...filter,

                            version,

                            status: "draft",

                            originalFilename:
                                filename,

                            sha256: hash,

                            fileSize:
                                buffer.length,

                            xlsx: buffer,

                            xml,

                            xmlSha256:
                                sha256(xml),

                            xmlSize,

                            metadata: parsed,

                            importedBy:
                                req.currentUser._id
                        });

                    return res.status(201).send({
                        message:
                            "Modelo importado. Aguardando revisao.",

                        duplicate: false,

                        template:
                            serialize(req, record)
                    });

                } catch (error) {
                    if (error.code !== 11000) {
                        throw error;
                    }

                    const duplicate =
                        await FactoryTemplate.findOne({
                            ...filter,
                            sha256: hash
                        }).lean();

                    if (duplicate) {
                        return res.status(200).send({
                            message:
                                "Este modelo ja foi importado.",

                            duplicate: true,

                            template:
                                serialize(req, duplicate)
                        });
                    }

                    // Em caso de importacao simultanea,
                    // consultar o proximo numero de versao.
                }
            }

            return res.status(409).send({
                message:
                    "Importacoes simultaneas. Tente novamente."
            });

        } catch (error) {
            return handleError(error, res, next);
        }
    };

// =====================================
// LISTAR MODELOS
// =====================================

module.exports.getFactoryTemplates =
    async (req, res, next) => {
        try {
            res.set("Cache-Control", "no-store");

            const filter = scope(req);

            const page =
                req.query.page ?? "1";

            const limit =
                req.query.limit ?? "20";

            if (
                typeof page !== "string" ||
                typeof limit !== "string" ||
                !/^\d+$/.test(page) ||
                !/^\d+$/.test(limit) ||
                Number(page) < 1 ||
                Number(page) > 10000 ||
                Number(limit) < 1 ||
                Number(limit) > 100
            ) {
                return res.status(400).send({
                    message: "Paginacao invalida."
                });
            }

            const currentPage =
                Number(page);

            const pageLimit =
                Number(limit);

            // Nao carregar arquivos ou a lista
            // completa de produtos na listagem.

            const projection = [
                "_id",
                "store",
                "supplier",
                "version",
                "status",
                "originalFilename",
                "sha256",
                "xmlSha256",
                "fileSize",
                "xmlSize",
                "metadata.parserVersion",
                "metadata.summary",
                "importedBy",
                "createdAt",
                "activatedAt"
            ].join(" ");

            const records =
                await FactoryTemplate.find(filter)
                    .select(projection)
                    .sort({ version: -1 })
                    .skip(
                        (currentPage - 1) *
                        pageLimit
                    )
                    .limit(pageLimit + 1)
                    .lean();

            return res.send({
                storeId:
                    String(req.store._id),

                supplierId:
                    String(req.supplier._id),

                page: currentPage,

                limit: pageLimit,

                hasMore:
                    records.length > pageLimit,

                items: records
                    .slice(0, pageLimit)
                    .map(record =>
                        serialize(req, record)
                    )
            });

        } catch (error) {
            return handleError(error, res, next);
        }
    };

// =====================================
// CONSULTAR MODELO E PRODUTOS
// =====================================

module.exports.getFactoryTemplate =
    async (req, res, next) => {
        try {
            res.set("Cache-Control", "no-store");

            const filter = scope(req);

            const {
                templateId
            } = req.params;

            if (!validId(templateId)) {
                return res.status(400).send({
                    message: "Modelo invalido."
                });
            }

            const record =
                await FactoryTemplate.findOne({
                    ...filter,
                    _id: templateId
                })
                    .select("-xlsx -xml")
                    .lean();

            if (!record) {
                return res.status(404).send({
                    message: "Modelo nao encontrado."
                });
            }

            return res.send(
                serialize(req, record, true)
            );

        } catch (error) {
            return handleError(error, res, next);
        }
    };

// =====================================
// DOWNLOAD DOS ARQUIVOS
// =====================================

module.exports.downloadFactoryTemplate =
    async (req, res, next) => {
        try {
            const filter = scope(req);

            const {
                templateId,
                format
            } = req.params;

            if (
                !validId(templateId) ||
                !["xlsx", "xml"].includes(format)
            ) {
                return res.status(400).send({
                    message:
                        "Modelo ou formato invalido."
                });
            }

            res.set({
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff"
            });

            const record =
                await FactoryTemplate.findOne({
                    ...filter,
                    _id: templateId
                })
                    .select(
                        format === "xlsx"
                            ? "+xlsx -metadata -xml"
                            : "+xml -metadata -xlsx"
                    );

            if (!record) {
                return res.status(404).send({
                    message:
                        "Modelo nao encontrado."
                });
            }

            const content =
                format === "xlsx"
                    ? Buffer.from(record.xlsx)
                    : Buffer.from(
                        record.xml,
                        "utf8"
                    );

            const expectedHash =
                format === "xlsx"
                    ? record.sha256
                    : record.xmlSha256;

            // Verificar se o arquivo armazenado
            // continua identico ao original.

            if (
                sha256(content) !== expectedHash
            ) {
                return res.status(500).send({
                    message:
                        "Falha de integridade do arquivo."
                });
            }

            const filename =
                `modelo-fabrica-v${record.version}-${record._id}.${format}`;

            res.attachment(filename);

            res.type(
                format === "xlsx"
                    ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                    : "application/xml"
            );

            return res.send(content);

        } catch (error) {
            return handleError(error, res, next);
        }
    };


// =====================================
// COMPARACAO E ATIVACAO
// =====================================

function comparisonError(message, statusCode = 409) {
    throw Object.assign(
        new Error(message),
        { statusCode }
    );
}

async function getComparisonRecords(req) {

    const filter = scope(req);

    const { templateId } = req.params;

    if (!validId(templateId)) {
        comparisonError("Modelo invalido.", 400);
    }

    const candidate = await FactoryTemplate.findOne({
        ...filter,
        _id: templateId
    }).lean();

    if (!candidate) {
        comparisonError("Modelo nao encontrado.", 404);
    }

    const activeId =
        req.supplier.factoryTemplateState?.activeTemplateId;

    let previous = null;

    if (activeId) {

        previous = await FactoryTemplate.findOne({
            ...filter,
            _id: activeId
        }).lean();

        if (!previous) {
            comparisonError(
                "Referencia do modelo vigente inconsistente."
            );
        }

    } else {

        const legacy = await FactoryTemplate.exists({
            ...filter,

            status: {
                $in: ["active", "archived"]
            }
        });

        if (legacy) {
            comparisonError(
                "Existem modelos antigos que precisam de migracao."
            );
        }
    }

    return { previous, candidate };
}

function canActivateTemplate(req, previous, candidate) {

    const history =
        req.supplier.factoryTemplateState?.history || [];

    const activatedBefore = history.some(entry =>
        String(entry.template) === String(candidate._id)
    );

    return Boolean(
        req.supplier.active &&

        !activatedBefore &&

        candidate.status === "draft" &&

        candidate.metadata.summary
            .unclassifiedDiscountProducts === 0 &&

        (
            !previous ||
            candidate.version > previous.version
        )
    );
}

module.exports.compareFactoryTemplate =
    async (req, res, next) => {
        try {
            res.set("Cache-Control", "no-store");

            const { previous, candidate } =
                await getComparisonRecords(req);

            return res.send({
                previous: previous
                    ? serialize(req, previous)
                    : null,

                candidate: serialize(req, candidate),

                firstActivation: previous === null,

                canActivate: canActivateTemplate(
                    req,
                    previous,
                    candidate
                ),

                reviewToken: createReviewToken(
                    previous,
                    candidate
                ),

                comparison: compareFactoryTemplates(
                    previous?.metadata || null,
                    candidate.metadata
                )
            });

        } catch (error) {
            return handleError(error, res, next);
        }
    };

module.exports.activateFactoryTemplate =
    async (req, res, next) => {
        try {
            res.set("Cache-Control", "no-store");

            if (
                req.body?.confirmed !== true ||
                typeof req.body.reviewToken !== "string" ||
                !/^[a-f0-9]{64}$/.test(req.body.reviewToken)
            ) {
                comparisonError(
                    "Confirme a revisao do modelo.",
                    400
                );
            }

            const { previous, candidate } =
                await getComparisonRecords(req);

            if (
                !canActivateTemplate(
                    req,
                    previous,
                    candidate
                )
            ) {
                comparisonError(
                    "Este modelo nao pode ser ativado."
                );
            }

            if (
                req.body.reviewToken !==
                createReviewToken(previous, candidate)
            ) {
                comparisonError(
                    "O modelo vigente mudou. Revise novamente."
                );
            }

            const history =
                req.supplier.factoryTemplateState?.history || [];

            if (history.length >= 10000) {
                comparisonError(
                    "Limite do historico de ativacoes atingido."
                );
            }

            const activatedAt = new Date();

            // Troca atomica: se outro usuario ativar
            // uma versao simultaneamente, esta operacao
            // sera rejeitada.



            const {
                syncFactoryLinkedCosts
            } = require("../utils/factoryOrderCalculator");

            const costSession =
                await require("mongoose").startSession();

            let result;

            try {

                result = await costSession.withTransaction(
                    async () => {

                    const session = costSession;

const updated = await Supplier.findOneAndUpdate(
                {
                    _id: req.supplier._id,

                    store: req.store._id,

                    type: "factory",

                    active: true,

                    "factoryTemplateState.activeTemplateId":
                        previous?._id || null
                },

                {
                    $set: {
                        "factoryTemplateState.activeTemplateId":
                            candidate._id,

                        "factoryTemplateState.activeVersion":
                            candidate.version,

                        updatedBy: req.currentUser._id
                    },

                    $push: {
                        "factoryTemplateState.history": {
                            template: candidate._id,
                            version: candidate.version,
                            activatedAt,
                            activatedBy: req.currentUser._id
                        }
                    }
                },

                {
                    session,
                    returnDocument: "after",
                    runValidators: true
                }
            ).lean();

            if (!updated) {
                comparisonError(
                    "Outra atualizacao ocorreu. Revise novamente."
                );
            }

                    const costSync = await syncFactoryLinkedCosts({

                        storeId: req.store._id,

                        supplierId: req.supplier._id,

                        templateId: candidate._id,

                        session
                    });

                    return { updated, costSync };

                }, {

                    readPreference: "primary",

                    readConcern: {
                        level: "snapshot"
                    },

                    writeConcern: {
                        w: "majority"
                    }
                });

            } finally {

                await costSession.endSession();
            }

            const { updated, costSync } = result;

            req.supplier = updated;

            return res.send({
                message: "Modelo ativado com sucesso.",

                previous: previous
                    ? serialize(req, previous)
                    : null,

                active: serialize(req, candidate),
                costSync,

                activatedAt
            });

        } catch (error) {
            return handleError(error, res, next);
        }
    };

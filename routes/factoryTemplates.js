const router = require("express").Router();

const multer = require("multer");

const auth = require("../middlewares/auth");

const storeAccess = require(
    "../middlewares/cash/storeAccess"
);

const Supplier = require(
    "../models/suppliers"
);

const {
    importFactoryTemplate,
    getFactoryTemplates,
    getFactoryTemplate,
    downloadFactoryTemplate,
    compareFactoryTemplate,
    activateFactoryTemplate
} = require("../controllers/factoryTemplates");

// =====================================
// PERMISSAO DO PROPRIETARIO
// =====================================

function requireOwner(req, res, next) {
    if (req.currentUser?.role !== "owner") {
        return res.status(403).send({
            message:
                "Operacao exclusiva do proprietario."
        });
    }

    return next();
}

// =====================================
// VALIDAR FORNECEDOR E UNIDADE
// =====================================

async function requireSupplier(req, res, next) {
    try {
        const {
            supplierId
        } = req.params;

        if (
            typeof supplierId !== "string" ||
            !/^[a-f0-9]{24}$/i.test(supplierId)
        ) {
            return res.status(400).send({
                message:
                    "Fornecedor invalido."
            });
        }

        const supplier =
            await Supplier.findOne({
                _id: supplierId,

                store: req.store._id,

                type: "factory"
            }).lean();

        if (!supplier) {
            return res.status(404).send({
                message:
                    "Fornecedor de fabrica nao encontrado."
            });
        }

        if (
            req.method === "POST" &&
            !supplier.active
        ) {
            return res.status(409).send({
                message:
                    "Fornecedor inativo."
            });
        }

        req.supplier = supplier;

        return next();

    } catch (error) {
        return next(error);
    }
}

// =====================================
// RECEBER ARQUIVO XLSX
// =====================================

const upload = multer({
    storage: multer.memoryStorage(),

    limits: {
        fileSize: 5 * 1024 * 1024,

        files: 1,

        fields: 0,

        parts: 2
    },

    fileFilter(req, file, callback) {
        if (
            !/\.xlsx$/i.test(
                file.originalname
            )
        ) {
            return callback(
                new Error(
                    "Apenas arquivos XLSX sao permitidos."
                )
            );
        }

        return callback(null, true);
    }
}).single("file");

function receiveFile(req, res, next) {
    upload(req, res, error => {
        if (error) {
            return res.status(
                error.code === "LIMIT_FILE_SIZE"
                    ? 413
                    : 400
            ).send({
                message:
                    error.code === "LIMIT_FILE_SIZE"

                        ? "A planilha excede 5 MB."

                        : "Arquivo ou upload invalido."
            });
        }

        return next();
    });
}

// =====================================
// MIDDLEWARES COMPARTILHADOS
// =====================================

const guards = [
    auth,
    storeAccess,
    requireOwner,
    requireSupplier
];

const base =
    "/store/:storeId/supplier/:supplierId";

// =====================================
// LISTAR MODELOS
// =====================================

router.get(
    base,
    ...guards,
    getFactoryTemplates
);

// =====================================
// IMPORTAR MODELO
// =====================================

router.post(
    base,
    ...guards,
    receiveFile,
    importFactoryTemplate
);

// =====================================
// CONSULTAR MODELO
// =====================================

router.get(
    `${base}/:templateId`,
    ...guards,
    getFactoryTemplate
);

// =====================================
// DOWNLOAD XLSX E XML
// =====================================

router.get(
    `${base}/:templateId/download/:format`,
    ...guards,
    downloadFactoryTemplate
);

router.get(
    base + "/:templateId/compare",
    ...guards,
    compareFactoryTemplate
);

router.post(
    base + "/:templateId/activate",
    ...guards,
    activateFactoryTemplate
);

module.exports = router;

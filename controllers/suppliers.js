const Supplier = require(
    "../models/suppliers"
);

const SUPPLIER_TYPES = [
    "factory",
    "other"
];

const TEXT_FIELDS = {
    name: 150,
    legalName: 200,
    document: 40,
    contactName: 150,
    phone: 40,
    email: 254,
    notes: 1000
};

const ALLOWED_FIELDS = [
    ...Object.keys(TEXT_FIELDS),
    "type",
    "active"
];

// =====================================
// FUNCOES AUXILIARES
// =====================================

function fail(message, statusCode = 400) {
    throw Object.assign(
        new Error(message),
        { statusCode }
    );
}

function handleError(error, res, next) {
    if (error.code === 11000) {
        return res.status(409).send({
            message:
                "Ja existe um fornecedor com este nome."
        });
    }

    if (error.name === "ValidationError") {
        return res.status(400).send({
            message:
                "Dados de fornecedor invalidos."
        });
    }

    if (
        [400, 403, 404, 409].includes(
            error.statusCode
        )
    ) {
        return res.status(error.statusCode).send({
            message: error.message
        });
    }

    return next(error);
}

function normalizeName(value) {
    return value
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/\s+/g, " ")
        .trim();
}

function escapeRegex(value) {
    return value.replace(
        /[.*+?^${}()|[\]\\]/g,
        "\\$&"
    );
}

function validId(value) {
    return (
        typeof value === "string" &&
        /^[a-f0-9]{24}$/i.test(value)
    );
}

function requireAccess(req, operational = false) {
    if (
        !req.store?._id ||
        !(
            req.currentUser?.role === "owner" ||
            (
                operational &&
                req.currentUser?.role === "employee"
            )
        )
    ) {
        fail(
            "Operacao nao autorizada.",
            403
        );
    }
}

let indexesPromise;

function ensureIndexes() {
    if (!indexesPromise) {
        indexesPromise = Supplier.createIndexes()
            .catch(error => {
                indexesPromise = null;
                throw error;
            });
    }

    return indexesPromise;
}

// =====================================
// VALIDAR DADOS
// =====================================

function normalizeSupplier(
    input,
    creating = false
) {
    if (
        !input ||
        typeof input !== "object" ||
        Array.isArray(input)
    ) {
        fail("Cadastro invalido.");
    }

    if (
        Object.keys(input).some(key =>
            !ALLOWED_FIELDS.includes(key)
        )
    ) {
        fail(
            "Existem campos nao permitidos."
        );
    }

    const data = {};

    for (
        const [field, maxLength]
        of Object.entries(TEXT_FIELDS)
    ) {
        if (
            !Object.prototype.hasOwnProperty.call(
                input,
                field
            )
        ) {
            continue;
        }

        if (
            typeof input[field] !== "string" ||
            input[field].length > maxLength
        ) {
            fail(`Campo invalido: ${field}.`);
        }

        data[field] =
            input[field].trim();
    }

    if (
        creating ||
        data.name !== undefined
    ) {
        if (!data.name) {
            fail(
                "Nome do fornecedor obrigatorio."
            );
        }

        data.nameKey =
            normalizeName(data.name);

        if (
            !data.nameKey ||
            data.nameKey.length > 150
        ) {
            fail("Nome invalido.");
        }
    }

    if (data.email !== undefined) {
        data.email =
            data.email.toLowerCase();

        if (
            data.email &&
            !/^[^\s@]+@[^\s@]+\.[^\s@]+$/
                .test(data.email)
        ) {
            fail("E-mail invalido.");
        }
    }

    if (input.type !== undefined) {
        if (
            !SUPPLIER_TYPES.includes(
                input.type
            )
        ) {
            fail("Tipo de fornecedor invalido.");
        }

        data.type = input.type;

    } else if (creating) {
        data.type = "other";
    }

    if (input.active !== undefined) {
        if (typeof input.active !== "boolean") {
            fail("Situacao invalida.");
        }

        data.active = input.active;

    } else if (creating) {
        data.active = true;
    }

    if (
        !creating &&
        Object.keys(data).length === 0
    ) {
        fail("Nenhuma alteracao informada.");
    }

    return data;
}

// =====================================
// FORMATAR RESPOSTA
// =====================================

function serializeSupplier(record) {
    return {
        _id: String(record._id),
        storeId: String(record.store),

        name: record.name,
        type: record.type,

        legalName: record.legalName || "",
        document: record.document || "",
        contactName: record.contactName || "",
        phone: record.phone || "",
        email: record.email || "",
        notes: record.notes || "",

        active: record.active,

        createdAt: record.createdAt,
        updatedAt: record.updatedAt
    };
}

// =====================================
// LISTAR FORNECEDORES
// =====================================

module.exports.getSuppliers =
    async (req, res, next) => {
        try {
            requireAccess(req, true);

            const employee =
                req.currentUser.role === "employee";

            res.set(
                "Cache-Control",
                "no-store"
            );

            const {
                status = "all",
                type = "all",
                q = "",
                page = "1",
                limit = "50"
            } = req.query;

            if (
                !["all", "active", "inactive"]
                    .includes(status) ||

                !["all", ...SUPPLIER_TYPES]
                    .includes(type) ||

                typeof q !== "string" ||
                q.length > 150 ||

                typeof page !== "string" ||
                !/^\d+$/.test(page) ||

                typeof limit !== "string" ||
                !/^\d+$/.test(limit)
            ) {
                fail("Filtros invalidos.");
            }

            const currentPage = Number(page);
            const pageLimit = Number(limit);

            if (
                !Number.isSafeInteger(currentPage) ||
                currentPage < 1 ||
                currentPage > 10000 ||

                !Number.isSafeInteger(pageLimit) ||
                pageLimit < 1 ||
                pageLimit > 100
            ) {
                fail("Paginacao invalida.");
            }

            const filter = {
                store: req.store._id
            };

            if (status !== "all") {
                filter.active =
                    status === "active";
            }

            if (type !== "all") {
                filter.type = type;
            }



            if (employee) {

                filter.type = "factory";
                filter.active = true;
            }

            const search =
                normalizeName(q);

            if (search) {
                filter.nameKey = {
                    $regex: escapeRegex(search)
                };
            }

            const records =
                await Supplier.find(filter)
                    .sort({
                        nameKey: 1,
                        _id: 1
                    })
                    .skip(
                        (currentPage - 1) *
                        pageLimit
                    )
                    .limit(pageLimit + 1)
                    .lean();

            return res.send({
                storeId:
                    String(req.store._id),

                page: currentPage,
                limit: pageLimit,

                hasMore:
                    records.length > pageLimit,

                items:
                    records
                        .slice(0, pageLimit)
                        .map(record => {

                            if (!employee) {
                                return serializeSupplier(record);
                            }

                            return {
                                _id: String(record._id),
                                storeId: String(record.store),
                                name: record.name,
                                type: record.type,
                                active: record.active
                            };
                        })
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
// CONSULTAR FORNECEDOR
// =====================================

module.exports.getSupplierById =
    async (req, res, next) => {
        try {
            requireAccess(req);

            res.set(
                "Cache-Control",
                "no-store"
            );

            const {
                supplierId
            } = req.params;

            if (!validId(supplierId)) {
                fail("Fornecedor invalido.");
            }

            const supplier =
                await Supplier.findOne({
                    _id: supplierId,

                    store: req.store._id
                }).lean();

            if (!supplier) {
                fail(
                    "Fornecedor nao encontrado.",
                    404
                );
            }

            return res.send(
                serializeSupplier(supplier)
            );

        } catch (error) {
            return handleError(
                error,
                res,
                next
            );
        }
    };

// =====================================
// CADASTRAR FORNECEDOR
// =====================================

module.exports.createSupplier =
    async (req, res, next) => {
        try {
            requireAccess(req);

            const data =
                normalizeSupplier(
                    req.body,
                    true
                );

            await ensureIndexes();

            const supplier =
                await Supplier.create({
                    ...data,

                    store:
                        req.store._id,

                    createdBy:
                        req.currentUser._id,

                    updatedBy:
                        req.currentUser._id
                });

            return res.status(201).send(
                serializeSupplier(supplier)
            );

        } catch (error) {
            return handleError(
                error,
                res,
                next
            );
        }
    };

// =====================================
// EDITAR FORNECEDOR
// =====================================

module.exports.updateSupplier =
    async (req, res, next) => {
        try {
            requireAccess(req);

            const {
                supplierId
            } = req.params;

            if (!validId(supplierId)) {
                fail("Fornecedor invalido.");
            }

            const data =
                normalizeSupplier(req.body);

            await ensureIndexes();

            const supplier =
                await Supplier.findOneAndUpdate(
                    {
                        _id: supplierId,

                        store: req.store._id
                    },
                    {
                        $set: {
                            ...data,

                            updatedBy:
                                req.currentUser._id
                        }
                    },
                    {
                        new: true,
                        runValidators: true
                    }
                ).lean();

            if (!supplier) {
                fail(
                    "Fornecedor nao encontrado.",
                    404
                );
            }

            return res.send(
                serializeSupplier(supplier)
            );

        } catch (error) {
            return handleError(
                error,
                res,
                next
            );
        }
    };

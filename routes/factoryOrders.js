const router = require("express").Router();

const auth = require("../middlewares/auth");

const storeAccess = require(
    "../middlewares/cash/storeAccess"
);

const Supplier = require(
    "../models/suppliers"
);

const {
    previewFactoryOrder,
    createFactoryOrder,
    getFactoryOrders,
    getFactoryOrder,
    updateFactoryOrder,
    cancelFactoryOrder
} = require("../controllers/factoryOrders");

// =====================================
// AUTORIZACAO DO PROPRIETARIO
// =====================================

function requireOwner(req, res, next) {

    if (req.currentUser?.role !== "owner") {

        return res.status(403).send({
            message:
                "Operação exclusiva do proprietário."
        });
    }

    return next();
}

// =====================================
// VALIDAR FORNECEDOR E UNIDADE
// =====================================

async function requireSupplier(req, res, next) {

    try {

        const { supplierId } = req.params;

        if (
            typeof supplierId !== "string" ||
            !/^[a-f0-9]{24}$/i.test(supplierId)
        ) {

            return res.status(400).send({
                message: "Fornecedor inválido."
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
                    "Fornecedor não encontrado nesta unidade."
            });
        }

        // Fornecedores inativos ainda podem ter
        // seus pedidos antigos consultados
        // ou cancelados.

        req.supplier = supplier;

        return next();

    } catch (error) {
        return next(error);
    }
}



function requireFactoryPurchaseOperator(req, res, next) {

    if (

        !["owner", "employee"].includes(
            req.currentUser?.role
        ) ||

        !req.currentUser?._id ||

        !req.store?._id

    ) {

        return res.status(403).send({

            message: "Operação não autorizada."
        });
    }

    // Esta autorização existe somente nas
    // rotas operacionais explicitamente liberadas.

    req.factoryPurchaseOperational = true;

    return next();
}


const guards = [
    auth,
    storeAccess,
    requireOwner,
    requireSupplier
];

const base =
    "/store/:storeId/supplier/:supplierId";

// =====================================
// CALCULAR PEDIDO SEM SALVAR
// =====================================

router.post(
    base + "/preview",

    auth,

    storeAccess,

    requireFactoryPurchaseOperator,

    requireSupplier,

    previewFactoryOrder
);

// =====================================
// CRIAR RASCUNHO
// =====================================

router.post(
    base,

    auth,

    storeAccess,

    requireFactoryPurchaseOperator,

    requireSupplier,

    createFactoryOrder
);

// =====================================
// LISTAR PEDIDOS
// =====================================

router.get(
    base,

    auth,

    storeAccess,

    requireFactoryPurchaseOperator,

    requireSupplier,

    getFactoryOrders
);

// =====================================
// CONSULTAR PEDIDO
// =====================================

router.get(
    base + "/:orderId",

    auth,

    storeAccess,

    requireFactoryPurchaseOperator,

    requireSupplier,

    getFactoryOrder
);

// =====================================
// EDITAR RASCUNHO
// =====================================

router.patch(
    base + "/:orderId",

    auth,

    storeAccess,

    requireFactoryPurchaseOperator,

    requireSupplier,

    updateFactoryOrder
);

// =====================================
// CANCELAR PEDIDO
// =====================================

router.post(
    base + "/:orderId/cancel",

    auth,

    storeAccess,

    requireFactoryPurchaseOperator,

    requireSupplier,

    cancelFactoryOrder
);



// =====================================
// EXPORTAR PLANILHA PREENCHIDA
// =====================================

router.get(

    base + "/:orderId/workbook",

    auth,

    storeAccess,

    requireFactoryPurchaseOperator,

    requireSupplier,

    require("../controllers/factoryOrders")
        .downloadFactoryOrderWorkbook
);



// =====================================
// CONFIGURACAO DE EMAIL DE COMPRAS
// =====================================

router.get(

    base + "/email/settings",

    ...guards,

    require("../controllers/factoryOrders")
        .getFactoryOrderEmailSettings
);

router.patch(

    base + "/email/settings",

    ...guards,

    require("../controllers/factoryOrders")
        .updateFactoryOrderEmailSettings
);



// =====================================
// PREVIA DO ENVIO POR EMAIL
// =====================================

router.get(

    base + "/:orderId/email/preview",

    auth,

    storeAccess,

    requireFactoryPurchaseOperator,

    requireSupplier,

    require("../controllers/factoryOrders")
        .previewFactoryOrderEmail
);



// =====================================
// ENVIO DE PEDIDOS POR EMAIL
// =====================================

router.get(

    base + "/:orderId/email/status",

    auth,

    storeAccess,

    requireFactoryPurchaseOperator,

    requireSupplier,

    require("../controllers/factoryOrders")
        .getFactoryOrderEmailStatus
);

router.post(

    base + "/:orderId/email/send",

    auth,

    storeAccess,

    requireFactoryPurchaseOperator,

    requireSupplier,

    require("../controllers/factoryOrders")
        .sendFactoryOrderEmail
);



router.post(

    base + "/:orderId/email/delivery/refresh",

    auth,

    storeAccess,

    requireFactoryPurchaseOperator,

    requireSupplier,

    require("../controllers/factoryOrders")
        .refreshFactoryOrderEmailDelivery
);



// =====================================
// RECUPERACAO DE ENVIOS
// =====================================

router.get(

    base + "/:orderId/email/recovery",

    ...guards,

    require("../controllers/factoryOrders")
        .getFactoryOrderEmailRecovery
);

router.post(

    base + "/:orderId/email/recovery/release",

    ...guards,

    require("../controllers/factoryOrders")
        .releaseFactoryOrderEmailDispatch
);



// =====================================
// CONFERENCIA FISICA DAS MERCADORIAS
// =====================================

// Nestas rotas, o funcionário pode conferir.
// Nenhuma alteração de estoque é permitida.

router.get(

    base + "/:orderId/receiving",

    auth,

    storeAccess,

    requireFactoryPurchaseOperator,

    requireSupplier,

    require("../controllers/factoryOrders")
        .getFactoryOrderReceiving
);

router.post(

    base + "/:orderId/receiving/preview",

    auth,

    storeAccess,

    requireFactoryPurchaseOperator,

    requireSupplier,

    require("../controllers/factoryOrders")
        .previewFactoryOrderReceiving
);



// =====================================
// HISTORICO DE ENTREGAS DA FABRICA
// =====================================

router.get(

    base + "/:orderId/receiving/records",

    auth,

    storeAccess,

    requireFactoryPurchaseOperator,

    requireSupplier,

    require("../controllers/factoryOrders")
        .getFactoryReceivingRecords
);

router.post(

    base + "/:orderId/receiving/records",

    auth,

    storeAccess,

    requireFactoryPurchaseOperator,

    requireSupplier,

    require("../controllers/factoryOrders")
        .createFactoryReceivingRecord
);



// =====================================
// APROVACAO DE RECEBIMENTOS
// =====================================

router.post(

    base + "/:orderId/receiving/records/:recordId/review",

    auth,

    storeAccess,

    requireFactoryPurchaseOperator,

    requireSupplier,

    require("../controllers/factoryOrders")
        .reviewFactoryReceivingRecord
);

module.exports = router;

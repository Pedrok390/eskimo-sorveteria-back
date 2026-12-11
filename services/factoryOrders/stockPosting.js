const { factoryReceiptError, calculateFactoryReceipt, factoryReceiptOrderItems, projectFactoryReceiptStock } = require("./receivingCalculation");

const { factoryStockPostingEnabled } = require("../../utils/factoryOrders/stockPostingPolicy");

async function moveFactoryReceivingRecordStock(

    order,

    record,

    actorId,

    session

) {

    if (!session?.inTransaction()) {

        throw factoryReceiptError(

            409,

            "A entrada de mercadorias exige uma transação."
        );
    }

    if (

        order.status !== "draft" ||

        order.emailDispatch?.status !== "accepted" ||

        !["pending_review", "approved"]
            .includes(record.status) ||

        record.orderRevision !== order.revision ||

        !actorId ||

        !record._id ||

        !order.factoryReceiving?.records?.some(item =>

            String(item._id) === String(record._id) &&

            item.status === record.status
        )

    ) {

        throw factoryReceiptError(

            409,

            "Recebimento indisponível para entrada no estoque."
        );
    }

    const StoreProduct =
        require("../../models/storeProducts");

    const FactoryProductMapping =
        require("../../models/factoryProductMappings");

    const StockMovement =
        require("../../models/stockMovements");

    const moveStock =
        require("../../utils/moveStock");

    const previousMovement =
        await StockMovement.exists({

            store: order.store,

            factoryOrder: order._id,

            factoryReceivingRecord: record._id

        }).session(session);

    if (previousMovement) {

        throw factoryReceiptError(

            409,

            "Já existe movimentação para esta conferência."
        );
    }

    // Revalidar os dados armazenados
    // antes de alterar qualquer produto.

    calculateFactoryReceipt(order, {

        expectedRevision: order.revision,

        items: record.items.map(item => ({

            factoryCode:
                item.factoryCode,

            goodUnits:
                item.goodUnits,

            damagedUnits:
                item.damagedUnits
        }))
    });

    const originals =
        factoryReceiptOrderItems(order);

    const plan = [];

    // =====================================
    // VALIDAR TODAS AS VINCULACOES
    // =====================================

    for (const item of record.items) {

        // Avariados não entram no estoque.

        if (item.goodUnits === 0) {
            continue;
        }

        const original =
            originals.get(item.factoryCode);

        const projection =
            projectFactoryReceiptStock(

                original,

                item.goodUnits
            );

        if (

            projection.issue ||

            !Number.isSafeInteger(
                projection.estimatedStockUnits
            ) ||

            projection.estimatedStockUnits < 1

        ) {

            throw factoryReceiptError(

                409,

                "Vinculação ou conversão inválida: " +

                    original.description
            );
        }

        const snapshot =
            original.mappingSnapshot;

        // Confirmar que a vinculação não
        // foi alterada após o pedido.

        const mapping =
            await FactoryProductMapping.findOne({

                _id: snapshot.mapping,

                store: order.store,

                supplier: order.supplier,

                factoryCode: item.factoryCode,

                active: true,

                revision: snapshot.revision,

                product: snapshot.product,

                storeProduct: snapshot.storeProduct,

                stockUnitsPerCrate:
                    snapshot.stockUnitsPerCrate,

                confirmedUnitsPerCrate:
                    original.unitsPerCrate

            })
                .session(session)
                .lean();

        if (!mapping) {

            throw factoryReceiptError(

                409,

                "A vinculação precisa ser revisada: " +

                    original.description
            );
        }

        const product =
            await StoreProduct.findOne({

                _id: snapshot.storeProduct,

                store: order.store,

                product: snapshot.product

            })
                .session(session)
                .lean();

        if (

            !product ||

            !Number.isFinite(product.stock) ||

            product.stock < 0 ||

            product.stock +
                projection.estimatedStockUnits >
                    Number.MAX_SAFE_INTEGER

        ) {

            throw factoryReceiptError(

                409,

                "Produto interno ou estoque inválido: " +

                    original.description
            );
        }

        plan.push({

            factoryCode:
                item.factoryCode,

            storeProductId:
                product._id,

            productId:
                product.product,

            quantity:
                projection.estimatedStockUnits
        });
    }

    // =====================================
    // EXECUTAR MOVIMENTACOES
    // =====================================

    const movements = [];

    for (const item of plan) {

        const result = await moveStock({

            storeProductId:
                item.storeProductId,

            type: "purchase",

            direction: "in",

            quantity:
                item.quantity,

            reason:

                "Recebimento do pedido #" +

                String(order._id)
                    .slice(-8)
                    .toUpperCase(),

            employee: actorId,

            session,

            factoryReceipt: {

                orderId: order._id,

                recordId: record._id,

                code: item.factoryCode,

                storeId: order.store,

                productId: item.productId
            }
        });

        if (

            !Number.isFinite(result.stockAfter) ||

            result.stockAfter > Number.MAX_SAFE_INTEGER

        ) {

            throw factoryReceiptError(

                409,

                "Quantidade de estoque acima do limite permitido."
            );
        }

        movements.push({

            movementId:
                String(result.movement._id),

            factoryCode:
                item.factoryCode,

            storeProductId:
                String(item.storeProductId),

            quantity:
                item.quantity,

            stockBefore:
                result.stockBefore,

            stockAfter:
                result.stockAfter
        });
    }

    return movements;
}

async function applyFactoryReceivingStockReview({

    order,
    record,
    state,
    decision,
    actorId,
    notes,
    excessAcknowledged,
    session

}) {

    const FactoryOrder = require("../../models/factoryOrders");

    const StockMovement = require("../../models/stockMovements");

    if (!session?.inTransaction()) {
        throw factoryReceiptError(
            409,
            "Transacao de estoque obrigatoria."
        );
    }

    const posting = decision === "approved";

    const legacy = record.status === "approved";

    if (
        !["approved", "rejected"].includes(decision) ||
        (
            record.status !== "pending_review" &&
            !(posting && legacy)
        )
    ) {
        throw factoryReceiptError(
            409,
            "Conferencia indisponivel para revisao."
        );
    }

    if (posting && !factoryStockPostingEnabled()) {
        throw factoryReceiptError(
            409,
            "Lancamento automatico ainda nao liberado neste ambiente."
        );
    }

    if (legacy && (!record.reviewedBy || !record.reviewedAt)) {
        throw factoryReceiptError(
            409,
            "Aprovacao anterior sem auditoria valida."
        );
    }

    const now = new Date();

    const changes = {
        "factoryReceiving.records.$.status":
            posting ? "posted" : "rejected"
    };

    // Preservar os dados da aprovacao antiga.

    if (!legacy) {

        changes["factoryReceiving.records.$.reviewedBy"] =
            actorId;

        changes["factoryReceiving.records.$.reviewedAt"] =
            now;

        changes["factoryReceiving.records.$.reviewNotes"] =
            notes;
    }

    changes["factoryReceiving.records.$.excessAcknowledged"] =
        posting &&
        (excessAcknowledged || record.excessAcknowledged === true);

    if (posting) {

        changes["factoryReceiving.records.$.postedBy"] =
            actorId;

        changes["factoryReceiving.records.$.postedAt"] =
            now;
    }

    // Reservar a revisao dentro da transacao.
    // Outra aprovacao concorrente nao podera
    // utilizar a mesma revisao.

    const updated = await FactoryOrder.findOneAndUpdate({

        _id: order._id,

        store: order.store,

        supplier: order.supplier,

        status: "draft",

        revision: order.revision,

        "emailDispatch.status": "accepted",

        "emailDispatch.claimId":
            order.emailDispatch.claimId,

        "factoryReceiving.revision": state.revision,

        "factoryReceiving.records": {

            $elemMatch: {

                _id: record._id,

                status: record.status,

                orderRevision: order.revision
            }
        }

    }, {

        $set: changes,

        $inc: {
            "factoryReceiving.revision": 1
        }

    }, {

        session,

        returnDocument: "after",

        runValidators: true

    })
        .select("+factoryReceiving")
        .lean();

    if (!updated) {

        throw factoryReceiptError(
            409,
            "Conferencia alterada simultaneamente ou ja processada."
        );
    }

    if (!posting) {
        return updated;
    }

    // Nao lancar novamente um recebimento
    // que ja possui movimentacoes associadas.

    const existing = await StockMovement.exists({

        factoryOrder: order._id,

        $or: [

            {
                factoryReceivingRecord: record._id
            },

            {
                factoryReceivingRecord: null
            }
        ]

    }).session(session);

    if (existing) {

        throw factoryReceiptError(
            409,
            "Existem movimentacoes anteriores. Revise o historico antes de lancar."
        );
    }

    const movements =
        await moveFactoryReceivingRecordStock(
            order,
            record,
            actorId,
            session
        );

    const originals = factoryReceiptOrderItems(order);

    const expected = new Map();

    for (const item of record.items) {

        if (item.goodUnits === 0) continue;

        const original = originals.get(item.factoryCode);

        const projection = projectFactoryReceiptStock(
            original,
            item.goodUnits
        );

        if (
            projection.issue ||
            !Number.isSafeInteger(projection.estimatedStockUnits) ||
            projection.estimatedStockUnits <= 0
        ) {

            throw factoryReceiptError(
                409,
                "Conversao de estoque invalida."
            );
        }

        expected.set(
            item.factoryCode,
            projection.estimatedStockUnits
        );
    }

    if (!Array.isArray(movements) ||
        movements.length !== expected.size) {

        throw factoryReceiptError(
            409,
            "Movimentacoes geradas inconsistentes."
        );
    }

    // Conferir as movimentacoes persistidas
    // antes de confirmar a transacao.

    const persisted = await StockMovement.find({

        factoryOrder: order._id,

        factoryReceivingRecord: record._id

    })
        .session(session)
        .lean();

    if (persisted.length !== expected.size) {

        throw factoryReceiptError(
            409,
            "Historico de estoque incompleto."
        );
    }

    for (const movement of persisted) {

        const original = originals.get(movement.factoryCode);

        if (

            !expected.has(movement.factoryCode) ||

            movement.quantity !==
                expected.get(movement.factoryCode) ||

            String(movement.store) !==
                String(order.store) ||

            String(movement.storeProduct) !==
                String(original.mappingSnapshot.storeProduct) ||

            String(movement.product) !==
                String(original.mappingSnapshot.product) ||

            movement.type !== "purchase" ||

            movement.direction !== "in" ||

            movement.stockAfter !==
                movement.stockBefore + movement.quantity

        ) {

            throw factoryReceiptError(
                409,
                "Movimentacao de estoque divergente."
            );
        }

        expected.delete(movement.factoryCode);
    }

    if (expected.size !== 0) {

        throw factoryReceiptError(
            409,
            "Existem produtos sem movimentacao."
        );
    }

    return updated;
}

module.exports = { moveFactoryReceivingRecordStock, applyFactoryReceivingStockReview };


const { findFactoryReceiptOrder, factoryReceiptOrderItems, calculateFactoryReceipt, projectFactoryReceiptStock } = require("../../services/factoryOrders/receivingCalculation");

module.exports.getFactoryOrderReceiving =
    async function getFactoryOrderReceiving(req, res, next) {

        try {

            res.set(
                "Cache-Control",
                "private, no-store"
            );

            const order =
                await findFactoryReceiptOrder(req);

            const items =
                factoryReceiptOrderItems(order);

            return res.json({

                storeId: String(order.store),

                supplierId: String(order.supplier),

                orderId: String(order._id),

                revision: order.revision,

                simulated:

                    order.emailDispatch.snapshot
                        .deliveryMode === "simulation",

                canConfirmStock:

                    ["owner", "employee"].includes(
                        req.currentUser.role
                    ),

                canApproveReceiving:

                    ["owner", "employee"].includes(
                        req.currentUser.role
                    ),


                stockPostingEnabled: false,

                items: [...items.values()].map(item => ({

                    factoryCode: item.factoryCode,

                    description: item.description,

                    orderedCrates: item.crates,

                    unitsPerCrate: item.unitsPerCrate,

                    expectedUnits: item.factoryUnits
                }))
            });

        } catch (error) {

            if (
                [400, 403, 404, 409]
                    .includes(error.statusCode)
            ) {

                return res.status(error.statusCode)
                    .json({
                        message: error.message
                    });
            }

            return next(error);
        }
    };

// =====================================
// PREVIA DA CONFERENCIA
// =====================================

module.exports.previewFactoryOrderReceiving =
    async function previewFactoryOrderReceiving(
        req,
        res,
        next
    ) {

        try {

            res.set(
                "Cache-Control",
                "private, no-store"
            );

            const order =
                await findFactoryReceiptOrder(req);

            const result =
                calculateFactoryReceipt(
                    order,
                    req.body
                );

            return res.json({

                storeId: String(order.store),

                supplierId: String(order.supplier),

                orderId: String(order._id),

                revision: order.revision,

                ...result
            });

        } catch (error) {

            if (
                [400, 403, 404, 409]
                    .includes(error.statusCode)
            ) {

                return res.status(error.statusCode)
                    .json({
                        message: error.message
                    });
            }

            return next(error);
        }
    };

module.exports.factoryReceiptInternals =
    Object.freeze({

        calculateFactoryReceipt,

        projectFactoryReceiptStock
    });


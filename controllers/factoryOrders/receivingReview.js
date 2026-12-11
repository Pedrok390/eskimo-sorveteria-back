const { factoryReceiptError, findFactoryReceiptOrder, factoryReceiptOrderItems } = require("../../services/factoryOrders/receivingCalculation");

const { factoryReceivingState, factoryReceivingResponse, serializeFactoryReceivingRecord } = require("../../services/factoryOrders/receivingHistory");

module.exports.createFactoryReceivingReviewHandler = function createFactoryReceivingReviewHandler(applyFactoryReceivingStockReview) {
    return async function reviewFactoryReceivingRecord(
        req,
        res,
        next
    ) {

        try {

            res.set(
                "Cache-Control",
                "private, no-store"
            );

            // Este método já valida o acesso
            // de proprietário ou funcionário.

            const order =
                await findFactoryReceiptOrder(req);

            const input = req.body;

            const allowed = [

                "expectedRevision",

                "expectedReceivingRevision",

                "decision",

                "confirmed",

                "acknowledgeExcess",

                "notes"
            ];

            if (

                !input ||

                typeof input !== "object" ||

                Array.isArray(input) ||

                Object.keys(input).some(
                    key => !allowed.includes(key)
                ) ||

                !Number.isSafeInteger(
                    input.expectedRevision
                ) ||

                input.expectedRevision < 1 ||

                !Number.isSafeInteger(
                    input.expectedReceivingRevision
                ) ||

                input.expectedReceivingRevision < 1 ||

                input.expectedReceivingRevision >=
                    Number.MAX_SAFE_INTEGER ||

                !["approve", "reject"]
                    .includes(input.decision) ||

                input.confirmed !== true ||

                typeof input.acknowledgeExcess !==
                    "boolean" ||

                typeof input.notes !== "string" ||

                input.notes.trim().length > 500

            ) {

                throw factoryReceiptError(

                    400,

                    "Dados da aprovação inválidos."
                );
            }

            const recordId =
                req.params.recordId;

            if (
                !/^[a-f0-9]{24}$/i.test(
                    String(recordId || "")
                )
            ) {

                throw factoryReceiptError(

                    400,

                    "Identificador da conferência inválido."
                );
            }

            const state =
                factoryReceivingState(order);

            if (

                order.revision !==
                    input.expectedRevision ||

                state.revision !==
                    input.expectedReceivingRevision

            ) {

                throw factoryReceiptError(

                    409,

                    "A conferência foi atualizada. Recarregue os dados."
                );
            }

            const record =
                state.records.find(item =>

                    String(item._id) ===
                        String(recordId)
                );

            if (!record) {

                throw factoryReceiptError(

                    404,

                    "Conferência não encontrada."
                );
            }

            if (


                (
                    record.status !== "pending_review" &&
                    !(
                        record.status === "approved" &&
                        input.decision === "approve"
                    )
                ) ||


                record.orderRevision !==
                    order.revision

            ) {

                throw factoryReceiptError(

                    409,

                    "Esta conferência não está disponível para aprovação."
                );
            }

            // =====================================
            // VALIDAR QUANTIDADES EXCEDENTES
            // =====================================

            const excessItems = [];

            if (input.decision === "approve") {

                const originals =
                    factoryReceiptOrderItems(order);

                const approved = new Map();

                for (const previous of state.records) {

                    if (
                        String(previous._id) === String(record._id)
                    ) continue;


                    if (

                        !["approved", "posted"]
                            .includes(previous.status)

                    ) continue;

                    for (const item of previous.items) {

                        approved.set(

                            item.factoryCode,

                            (approved.get(
                                item.factoryCode
                            ) || 0) +

                            item.goodUnits
                        );
                    }
                }

                for (const item of record.items) {

                    const original =
                        originals.get(item.factoryCode);

                    if (!original) {

                        throw factoryReceiptError(

                            409,

                            "Produto da conferência não encontrado."
                        );
                    }

                    const previousUnits =
                        approved.get(
                            item.factoryCode
                        ) || 0;

                    const remaining = Math.max(

                        0,

                        original.factoryUnits -
                            previousUnits
                    );

                    if (item.goodUnits > remaining) {

                        excessItems.push({

                            factoryCode:
                                item.factoryCode,

                            description:
                                original.description,

                            excessUnits:
                                item.goodUnits - remaining
                        });
                    }
                }

                if (

                    excessItems.length &&

                    !input.acknowledgeExcess

                ) {

                    return res.status(409).json({

                        message:

                            "Existem unidades excedentes. Confirme a divergência antes de aprovar.",

                        code:
                            "EXCESS_CONFIRMATION_REQUIRED",

                        excessItems
                    });
                }
            }

            // =====================================
            // APROVACAO ATOMICA
            // =====================================

            const FactoryOrder =
                require("../../models/factoryOrders");

            const decision =

                input.decision === "approve"

                    ? "approved"

                    : "rejected";



            const mongoose = require("mongoose");

            const session = await mongoose.startSession();

            let updated;

            try {

                await session.withTransaction(async () => {

                    updated = await applyFactoryReceivingStockReview({

                        order,

                        record,

                        state,

                        decision,

                        actorId: req.currentUser._id,

                        notes: input.notes.trim(),

                        excessAcknowledged:

                            decision === "approved" &&
                            input.acknowledgeExcess &&
                            excessItems.length > 0,

                        session
                    });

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

                await session.endSession();
            }

            if (!updated) {

                throw factoryReceiptError(
                    409,
                    "Lancamento nao confirmado."
                );
            }

            const reviewed =
                factoryReceivingState(updated)
                    .records.find(item =>

                        String(item._id) ===
                            String(recordId)
                    );

            return res.json({

                ...factoryReceivingResponse(updated),

                record:
                    serializeFactoryReceivingRecord(
                        reviewed
                    ),

                stockUpdated: decision === "approved",

                message:

                    decision === "approved"

                        ? "Recebimento aprovado e lançado no estoque."

                        : "Conferência rejeitada. As quantidades foram retiradas do recebimento acumulado."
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
};


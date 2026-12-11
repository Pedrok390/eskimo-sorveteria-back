const { factoryReceiptError, findFactoryReceiptOrder, calculateFactoryReceipt } = require("../../services/factoryOrders/receivingCalculation");

const { factoryStockPostingEnabled } = require("../../utils/factoryOrders/stockPostingPolicy");

const {
    FACTORY_RECEIVING_MAX_RECORDS,
    FACTORY_RECEIVING_MAX_LINES,
    factoryReceivingState,
    summarizeFactoryReceiving,
    serializeFactoryReceivingRecord,
    factoryReceivingResponse
} = require("../../services/factoryOrders/receivingHistory");

module.exports.getFactoryReceivingRecords =
    async function getFactoryReceivingRecords(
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

            return res.json(
                factoryReceivingResponse(order)
            );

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

module.exports.createFactoryReceivingRecordHandler = function createFactoryReceivingRecordHandler(applyFactoryReceivingStockReview) {
    return async function createFactoryReceivingRecord(
        req,
        res,
        next
    ) {

        try {

            res.set(
                "Cache-Control",
                "private, no-store"
            );

            const mongoose =
                require("mongoose");

            const { createHash } =
                require("node:crypto");

            const FactoryOrder =
                require("../../models/factoryOrders");

            const order =
                await findFactoryReceiptOrder(req);

            const input = req.body;

            const allowed = [

                "expectedRevision",

                "expectedReceivingRevision",

                "confirmed",

                "acknowledgeExcess",

                "clientRequestId",

                "items",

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
                    input.expectedReceivingRevision
                ) ||

                input.expectedReceivingRevision < 0 ||

                typeof input.clientRequestId !== "string" ||

                !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
                    .test(input.clientRequestId) ||

                typeof input.notes !== "string" ||

                input.notes.trim().length > 1000

            ) {

                throw factoryReceiptError(

                    400,

                    "Dados do recebimento inválidos."
                );
            }

            // Validar produtos e quantidades
            // usando o calculador já aprovado.

            calculateFactoryReceipt(order, {

                expectedRevision:
                    input.expectedRevision,

                items:
                    input.items
            });

            const items = input.items.map(item => ({

                factoryCode:
                    item.factoryCode,

                goodUnits:
                    item.goodUnits,

                damagedUnits:
                    item.damagedUnits

            })).sort((a, b) =>

                a.factoryCode.localeCompare(
                    b.factoryCode
                )
            );

            const requestId =
                input.clientRequestId.toLowerCase();

            const requestHash =
                createHash("sha256")
                    .update(JSON.stringify({

                        expectedRevision:
                            input.expectedRevision,

                        expectedReceivingRevision:
                            input.expectedReceivingRevision,

                        items,

                        notes:
                            input.notes.trim(),

                        ...(input.confirmed !== undefined

                            ? { confirmed: input.confirmed }

                            : {}),

                        ...(input.acknowledgeExcess !== undefined

                            ? {
                                acknowledgeExcess:
                                    input.acknowledgeExcess
                            }

                            : {})

                    }))
                    .digest("hex");

            const state =
                factoryReceivingState(order);

            // Repetições da mesma requisição
            // retornam o registro existente.

            function replay(currentOrder) {

                const existing =
                    factoryReceivingState(currentOrder)
                        .records.find(record =>

                            record.clientRequestId ===
                                requestId
                        );

                if (!existing) {
                    return null;
                }

                if (
                    existing.requestHash !== requestHash
                ) {

                    throw factoryReceiptError(

                        409,

                        "Identificador de recebimento reutilizado com outros dados."
                    );
                }

                return existing;
            }

            const existing =
                replay(order);

            if (existing) {

                return res.json({

                    ...factoryReceivingResponse(order),

                    record:
                        serializeFactoryReceivingRecord(
                            existing
                        ),

                    replayed: true,

                    stockUpdated: false
                });
            }

            if (

                state.revision !==
                    input.expectedReceivingRevision

            ) {

                throw factoryReceiptError(

                    409,

                    "Outro recebimento foi registrado. Atualize a conferência."
                );
            }



            // REGISTRO COM LANCAMENTO AUTOMATICO

            if (!factoryStockPostingEnabled()) {

                throw factoryReceiptError(

                    409,

                    "O lançamento automático não está liberado neste ambiente."
                );
            }

            if (

                input.confirmed !== true ||

                typeof input.acknowledgeExcess !== "boolean"

            ) {

                throw factoryReceiptError(

                    400,

                    "Confirme as quantidades do recebimento."
                );
            }

            if (state.records.some(record =>

                ["pending_review", "approved"]
                    .includes(record.status)

            )) {

                throw factoryReceiptError(

                    409,

                    "Conclua ou rejeite os recebimentos anteriores antes de registrar uma nova entrega."
                );
            }

            const summary =
                summarizeFactoryReceiving(order);

            const excessItems = items.filter(item => {

                const previous = summary.items.find(

                    value =>
                        value.factoryCode === item.factoryCode
                );

                return item.goodUnits >
                    previous.pendingUnits;
            });

            if (

                excessItems.length > 0 &&

                input.acknowledgeExcess !== true

            ) {

                throw factoryReceiptError(

                    409,

                    "Confirme as quantidades excedentes antes de registrar."
                );
            }

            const totalLines =
                state.records.reduce(

                    (sum, record) =>
                        sum + record.items.length,

                    0
                );

            if (

                state.records.length >=
                    FACTORY_RECEIVING_MAX_RECORDS ||

                totalLines + items.length >
                    FACTORY_RECEIVING_MAX_LINES

            ) {

                throw factoryReceiptError(

                    409,

                    "Limite de registros de recebimento atingido."
                );
            }

            const record = {

                _id:
                    new mongoose.Types.ObjectId(),

                clientRequestId:
                    requestId,

                requestHash,

                orderRevision:
                    order.revision,

                receivingRevision:
                    state.revision + 1,

                status:
                    "pending_review",

                items,

                notes:
                    input.notes.trim(),

                countedBy:
                    req.currentUser._id,

                countedAt:
                    new Date()
            };

            // Conferir totais acumulados antes
            // de gravar qualquer informação.

            summarizeFactoryReceiving({

                ...order,

                factoryReceiving: {

                    revision: state.revision + 1,

                    records: [

                        ...state.records,

                        record
                    ]
                }
            });

            // =====================================
            // GRAVACAO ATOMICA
            // =====================================

            const filter = {

                _id:
                    order._id,

                store:
                    order.store,

                supplier:
                    order.supplier,

                status:
                    "draft",

                revision:
                    input.expectedRevision,

                "emailDispatch.status":
                    "accepted",

                "emailDispatch.claimId":
                    order.emailDispatch.claimId,

                "factoryReceiving.records.clientRequestId": {

                    $ne: requestId
                }
            };

            if (state.revision === 0) {

                filter.$or = [

                    {
                        "factoryReceiving.revision": 0
                    },

                    {
                        "factoryReceiving.revision": {
                            $exists: false
                        }
                    }
                ];

            } else {

                filter["factoryReceiving.revision"] =
                    state.revision;
            }



            const session = await mongoose.startSession();

            let updated = null;

            try {

                await session.withTransaction(async () => {

                    updated = null;

const saved =
                await FactoryOrder.findOneAndUpdate(

                    filter,

                    {

                        $push: {

                            "factoryReceiving.records":
                                record
                        },

                        $inc: {

                            "factoryReceiving.revision":
                                1
                        }
                    },

                    {

                        session,
                        returnDocument: "after",

                        runValidators: true
                    }

                )
                    .select("+factoryReceiving")
                    .lean();



                    if (!saved) return;

                    const savedState =
                        factoryReceivingState(saved);

                    const savedRecord =
                        savedState.records.find(item =>

                            String(item._id) ===
                                String(record._id)
                        );

                    if (!savedRecord) {

                        throw factoryReceiptError(

                            409,

                            "Registro do recebimento não localizado."
                        );
                    }

                    updated = await applyFactoryReceivingStockReview({

                        order: saved,

                        record: savedRecord,

                        state: savedState,

                        decision: "approved",

                        actorId: req.currentUser._id,

                        notes: "",

                        excessAcknowledged:

                            excessItems.length > 0 &&

                            input.acknowledgeExcess === true,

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

                // Verificar se uma requisição
                // idêntica acabou de ser concluída.

                const current =
                    await findFactoryReceiptOrder(req);

                const repeated =
                    replay(current);

                if (repeated) {

                    return res.json({

                        ...factoryReceivingResponse(current),

                        record:
                            serializeFactoryReceivingRecord(
                                repeated
                            ),

                        replayed: true,

                        stockUpdated: false
                    });
                }

                throw factoryReceiptError(

                    409,

                    "A conferência foi alterada simultaneamente. Atualize os dados."
                );
            }

            return res.status(201).json({

                ...factoryReceivingResponse(updated),

                record:

                    serializeFactoryReceivingRecord(

                        factoryReceivingState(updated)
                            .records.find(item =>

                                String(item._id) ===
                                    String(record._id)
                            )
                    ),

                replayed: false,
                stockUpdated: true,

                message:

                    "Recebimento registrado e lançado no estoque."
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


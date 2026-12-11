module.exports.downloadFactoryOrderWorkbook =
    async function downloadFactoryOrderWorkbook(
        req,
        res,
        next
    ) {

        const FactoryOrder =
            require("../../models/factoryOrders");

        const FactoryTemplate =
            require("../../models/factoryTemplates");

        const Supplier =
            require("../../models/suppliers");

        const {
            generateFactoryOrderWorkbook
        } = require(
            "../../utils/factoryOrderWorkbook"
        );

        function respond(status, message) {

            return res.status(status).json({
                message
            });
        }

        try {

            res.set(
                "Cache-Control",
                "private, no-store, max-age=0"
            );

            // =====================================
            // VALIDAR PERMISSAO E ESCOPO
            // =====================================

            if (
                !(

            req.currentUser?.role === "owner" ||

            (

                req.currentUser?.role === "employee" &&

                req.factoryPurchaseOperational === true
            )
        )
            ) {

                return respond(

                    403,

                    "Somente o proprietário pode exportar pedidos."
                );
            }

            const storeId = req.store?._id;

            const supplierId = req.supplier?._id;

            const orderId = req.params.orderId;

            if (
                !storeId ||

                !supplierId ||

                req.supplier?.type !== "factory" ||

                String(req.supplier.store) !==
                    String(storeId)
            ) {

                return respond(
                    403,
                    "Fornecedor ou unidade inválida."
                );
            }

            if (
                !/^[a-f0-9]{24}$/i.test(
                    String(orderId || "")
                )
            ) {

                return respond(
                    400,
                    "Identificador de pedido inválido."
                );
            }

            // =====================================
            // VALIDAR REVISAO DO PEDIDO
            // =====================================

            const rawRevision = req.query.revision;

            if (
                typeof rawRevision !== "string" ||

                !/^[1-9]\d*$/.test(rawRevision)
            ) {

                return respond(

                    400,

                    "Informe a revisão atual do pedido."
                );
            }

            const revision = Number(rawRevision);

            if (!Number.isSafeInteger(revision)) {

                return respond(
                    400,
                    "Revisão inválida."
                );
            }

            // =====================================
            // RECUPERAR PEDIDO SALVO
            // =====================================

            const orderScope = {

                _id: orderId,

                store: storeId,

                supplier: supplierId
            };

            const order = await FactoryOrder
                .findOne(orderScope)
                .select("+templateSha256")
                .lean();

            if (!order) {

                return respond(
                    404,
                    "Pedido não encontrado."
                );
            }

            if (order.status !== "draft") {

                return respond(

                    409,

                    "Este pedido não está disponível para exportação."
                );
            }

            if (order.revision !== revision) {

                return respond(

                    409,

                    "O pedido foi atualizado. Reabra os detalhes antes de exportar."
                );
            }

            // =====================================
            // VALIDAR MODELO VIGENTE
            // =====================================

            const supplierScope = {

                _id: supplierId,

                store: storeId,

                type: "factory",

                active: true,

                "factoryTemplateState.activeTemplateId":
                    order.template
            };

            const supplier =
                await Supplier.findOne(
                    supplierScope
                ).lean();

            if (!supplier) {

                return respond(

                    409,

                    "O modelo do pedido não está mais vigente."
                );
            }

            // =====================================
            // RECUPERAR XLSX ORIGINAL
            // =====================================

            const template =
                await FactoryTemplate.findOne({

                    _id: order.template,

                    store: storeId,

                    supplier: supplierId

                }).select("+xlsx -xml");

            if (!template?.xlsx) {

                return respond(

                    409,

                    "Arquivo original do modelo indisponível."
                );
            }

            if (

                template.sha256 !==
                    order.templateSha256 ||

                template.version !==
                    order.templateVersion

            ) {

                return respond(

                    409,

                    "A versão do modelo não corresponde ao pedido."
                );
            }

            // =====================================
            // GERAR XLSX PREENCHIDO
            // =====================================

            const original =
                Buffer.from(template.xlsx);

            const { loadFactoryOrderHeader } = require("../../utils/factoryOrderWorkbookHeader");
            const workbookHeader = await loadFactoryOrderHeader(order);
            const generated =
                await generateFactoryOrderWorkbook(original, order, workbookHeader);

            if (

                !Buffer.isBuffer(generated.buffer) ||

                !generated.buffer.length ||

                generated.audit?.headerCells?.length !== 5 ||

                generated.audit
                    ?.formulaRecalculationVerified !== true ||

                generated.audit.totals
                    ?.netInCents !== order.totals.netInCents

            ) {

                return respond(

                    409,

                    "Não foi possível validar os valores da planilha."
                );
            }

            // =====================================
            // VERIFICAR ALTERACOES CONCORRENTES
            // =====================================

            const [currentOrder, currentSupplier] =
                await Promise.all([

                    FactoryOrder.exists({

                        ...orderScope,

                        status: "draft",

                        revision,

                        template: order.template,

                        templateSha256:
                            order.templateSha256
                    }),

                    Supplier.exists(
                        supplierScope
                    )
                ]);

            if (!currentOrder || !currentSupplier) {

                return respond(

                    409,

                    "O pedido ou modelo foi alterado durante a geração."
                );
            }

            // =====================================
            // DEFINIR NOME DO ARQUIVO
            // =====================================

            const storeCode =
                String(
                    req.store.code || "LOJA"
                )
                    .normalize("NFD")
                    .replace(/[\u0300-\u036f]/g, "")
                    .replace(/[^a-zA-Z0-9_-]/g, "")
                    .slice(0, 40)
                    .toUpperCase() || "LOJA";

            const filename =

                "Pedido-" +

                storeCode + "-" +

                String(order._id) +

                "-r" + revision +

                ".xlsx";

            // =====================================
            // ENVIAR ARQUIVO
            // =====================================

            res.set({

                "Content-Type":

                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",

                "Content-Disposition":

                    'attachment; filename="' +
                    filename + '"',

                "Content-Length":

                    String(generated.buffer.length),

                "X-Content-Type-Options":
                    "nosniff",

                "X-Factory-Order-Revision":
                    String(revision),

                "X-Factory-Workbook-Sha256":
                    generated.sha256
            });

            return res.status(200)
                .send(generated.buffer);

        } catch (error) {

            if (res.headersSent) {
                return next(error);
            }

            if (
                error.statusCode === 400 ||

                error.statusCode === 409
            ) {

                return respond(

                    409,

                    error.message
                );
            }

            return next(error);
        }
    };

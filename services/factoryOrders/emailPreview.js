const { factoryEmailScope, serializeFactoryEmailSettings, normalizeFactoryEmail } = require("../../utils/factoryOrders/emailSettings");

const { factoryOrderEmailDeliveryPolicy } = require("../../utils/factoryOrders/emailPolicy");

function factoryEmailPreviewError(
    statusCode,
    message
) {

    return Object.assign(

        new Error(message),

        { statusCode }
    );
}

async function buildFactoryOrderEmailPreview(
    req,
    revision
) {

    const FactoryOrder =
        require("../../models/factoryOrders");

    const FactoryTemplate =
        require("../../models/factoryTemplates");

    const Supplier =
        require("../../models/suppliers");

    const {
        createHash
    } = require("node:crypto");

    const {
        generateFactoryOrderWorkbook
    } = require(
        "../../utils/factoryOrderWorkbook"
    );

    // =====================================
    // VALIDAR ESCOPO
    // =====================================

    const scope =
        factoryEmailScope(req);

    if (!scope) {

        throw factoryEmailPreviewError(

            403,

            "Acesso não autorizado."
        );
    }

    const orderId =
        req.params.orderId;

    if (
        !/^[a-f0-9]{24}$/i.test(
            String(orderId || "")
        )
    ) {

        throw factoryEmailPreviewError(

            400,

            "Identificador do pedido inválido."
        );
    }

    if (
        !Number.isSafeInteger(revision) ||
        revision < 1
    ) {

        throw factoryEmailPreviewError(

            400,

            "Revisão do pedido inválida."
        );
    }

    const storeId = req.store._id;

    const supplierId = req.supplier._id;

    const orderScope = {

        _id: orderId,

        store: storeId,

        supplier: supplierId
    };

    // =====================================
    // RECUPERAR PEDIDO
    // =====================================

    const order =
        await FactoryOrder.findOne(
            orderScope
        )
            .select("+templateSha256")
            .lean();

    if (!order) {

        throw factoryEmailPreviewError(

            404,

            "Pedido não encontrado."
        );
    }

    if (order.status !== "draft") {

        throw factoryEmailPreviewError(

            409,

            "Somente pedidos em rascunho podem ser preparados para envio."
        );
    }



    if (order.emailDispatch !== undefined) {

        throw factoryEmailPreviewError(

            409,

            "Este pedido já possui um envio reservado ou registrado."
        );
    }

    if (order.revision !== revision) {

        throw factoryEmailPreviewError(

            409,

            "O pedido foi alterado. Reabra os detalhes."
        );
    }

    // =====================================
    // RECUPERAR FORNECEDOR E MODELO VIGENTE
    // =====================================

    const supplierScope = {

        ...scope,

        active: true,

        "factoryTemplateState.activeTemplateId":
            order.template
    };

    const supplier =
        await Supplier.findOne(
            supplierScope
        ).lean();

    if (!supplier) {

        throw factoryEmailPreviewError(

            409,

            "Fornecedor inativo ou modelo desatualizado."
        );
    }

    // =====================================
    // VALIDAR CONFIGURACAO DE EMAIL
    // =====================================

    const configuration =
        serializeFactoryEmailSettings(
            req,
            supplier
        );

    const settings =
        configuration.settings;

    const recipient =
        normalizeFactoryEmail(
            settings.recipient
        );

    if (!recipient) {

        throw factoryEmailPreviewError(

            409,

            "Configure o destinatário dos pedidos antes de continuar."
        );
    }

    if (
        !Array.isArray(settings.cc) ||
        settings.cc.length > 5 ||
        !Number.isSafeInteger(settings.revision) ||
        settings.revision < 1
    ) {

        throw factoryEmailPreviewError(

            409,

            "Configuração de e-mail inválida."
        );
    }

    const cc =
        settings.cc.map(
            normalizeFactoryEmail
        );

    const replyTo =
        normalizeFactoryEmail(
            settings.replyTo
        );

    if (cc.some(email => !email)) {

        throw factoryEmailPreviewError(

            409,

            "Destinatário em cópia inválido."
        );
    }

    const addresses =
        [recipient, ...cc].map(
            email => email.toLowerCase()
        );

    if (
        new Set(addresses).size !==
        addresses.length
    ) {

        throw factoryEmailPreviewError(

            409,

            "Destinatários duplicados."
        );
    }

    // =====================================
    // VALIDAR NOME DA UNIDADE
    // =====================================

    const storeName =
        String(req.store.name || "")
            .trim();

    if (
        !storeName ||
        /[\r\n\u0000-\u001f\u007f]/
            .test(storeName)
    ) {

        throw factoryEmailPreviewError(

            409,

            "Nome da unidade inválido."
        );
    }

    const subject =
        "Pedido " + storeName;

    const text =
        "Segue anexo pedido da " +
        storeName;

    // =====================================
    // RECUPERAR PLANILHA ORIGINAL
    // =====================================

    const template =
        await FactoryTemplate.findOne({

            _id: order.template,

            store: storeId,

            supplier: supplierId

        }).select("+xlsx -xml");

    if (
        !template?.xlsx ||

        template.sha256 !==
            order.templateSha256 ||

        template.version !==
            order.templateVersion
    ) {

        throw factoryEmailPreviewError(

            409,

            "Modelo original incompatível com o pedido."
        );
    }

    // =====================================
    // GERAR E VALIDAR ANEXO
    // =====================================

    const { loadFactoryOrderHeader } = require("../../utils/factoryOrderWorkbookHeader");
    const workbookHeader = await loadFactoryOrderHeader(order);
    const generated =
        await generateFactoryOrderWorkbook(Buffer.from(template.xlsx), order, workbookHeader);

    if (

        !Buffer.isBuffer(generated.buffer) ||

        !generated.buffer.length ||

        generated.audit?.headerCells?.length !== 5 ||

        generated.audit
            ?.formulaRecalculationVerified !== true ||

        generated.audit.totals
            ?.netInCents !==
                order.totals.netInCents

    ) {

        throw factoryEmailPreviewError(

            409,

            "Não foi possível validar a planilha preenchida."
        );
    }

    // =====================================
    // CONFERIR ALTERACOES CONCORRENTES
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

            Supplier.exists({

                ...supplierScope,

                "factoryOrderEmail.revision":
                    settings.revision
            })

        ]);

    if (!currentOrder || !currentSupplier) {

        throw factoryEmailPreviewError(

            409,

            "O pedido ou a configuração mudou durante a geração."
        );
    }

    // =====================================
    // NOME DO ARQUIVO
    // =====================================

    const storeCode =
        String(req.store.code || "LOJA")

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
    // IDENTIFICADOR DA PREVIA
    // =====================================

    const delivery =
        factoryOrderEmailDeliveryPolicy();

    const snapshot = {

        deliveryMode:
            delivery.mode,

        from:
            delivery.from,

        formatVersion: 1,

        storeId: String(storeId),

        supplierId: String(supplierId),

        orderId: String(order._id),

        revision,

        settingsRevision:
            settings.revision,

        templateId:
            String(order.template),

        templateVersion:
            template.version,

        templateSha256:
            template.sha256,

        recipient,

        cc,

        replyTo,

        subject,

        text,

        filename,

        totals:
            generated.audit.totals,

        workbookHeader,

        quantities:
            order.items.map(item => ({

                factoryCode:
                    item.factoryCode,

                crates:
                    item.crates
            }))
    };

    const previewToken =
        createHash("sha256")

            .update(
                JSON.stringify(snapshot)
            )

            .digest("hex");

    // O buffer fica disponível somente
    // internamente para o futuro envio.
    // A rota de prévia não envia e-mails.

    return {

        snapshot,

        previewToken,

        generated
    };
}

module.exports = { factoryEmailPreviewError, buildFactoryOrderEmailPreview };


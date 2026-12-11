const { factoryEmailPreviewError } = require("./emailPreview");

async function reserveFactoryOrderDispatch({

    snapshot,

    previewToken,

    actorId

}) {

    const FactoryOrder =
        require("../../models/factoryOrders");

    const {
        randomUUID,
        createHash
    } = require("node:crypto");

    const validObjectId = value =>

        /^[a-f0-9]{24}$/i.test(
            String(value || "")
        );

    if (

        !snapshot ||

        snapshot.formatVersion !== 1 ||

        !validObjectId(snapshot.storeId) ||

        !validObjectId(snapshot.supplierId) ||

        !validObjectId(snapshot.orderId) ||

        !validObjectId(snapshot.templateId) ||

        !validObjectId(actorId) ||

        !Number.isSafeInteger(snapshot.revision) ||

        snapshot.revision < 1 ||

        !Number.isSafeInteger(
            snapshot.settingsRevision
        ) ||

        snapshot.settingsRevision < 1 ||

        !Number.isSafeInteger(
            snapshot.templateVersion
        ) ||

        snapshot.templateVersion < 1 ||

        !/^[a-f0-9]{64}$/
            .test(snapshot.templateSha256 || "") ||

        !Number.isSafeInteger(
            snapshot.totals?.netInCents
        )

    ) {

        throw factoryEmailPreviewError(

            400,

            "Dados da reserva inválidos."
        );
    }

    const calculatedToken =
        createHash("sha256")

            .update(
                JSON.stringify(snapshot)
            )

            .digest("hex");

    if (
        calculatedToken !== previewToken
    ) {

        throw factoryEmailPreviewError(

            409,

            "A prévia não corresponde aos dados do envio."
        );
    }

    const claimId =
        randomUUID();

    const now =
        new Date();

    const dispatch = {

        status: "reserved",

        claimId,

        idempotencyKey:
            "factory-order-" +
            snapshot.orderId,

        previewToken,

        orderRevision:
            snapshot.revision,

        settingsRevision:
            snapshot.settingsRevision,

        snapshot,

        reservedBy:
            actorId,

        reservedAt:
            now,

        updatedAt:
            now,

        acceptedAt: null,

        providerId: "",

        errorCode: ""
    };

    // O filtro e a gravação são executados
    // atomicamente sobre o mesmo documento.

    const reserved =
        await FactoryOrder.findOneAndUpdate(

            {

                _id:
                    snapshot.orderId,

                store:
                    snapshot.storeId,

                supplier:
                    snapshot.supplierId,

                template:
                    snapshot.templateId,

                templateVersion:
                    snapshot.templateVersion,

                templateSha256:
                    snapshot.templateSha256,

                revision:
                    snapshot.revision,

                status:
                    "draft",

                "totals.netInCents":
                    snapshot.totals.netInCents,

                emailDispatch: {
                    $exists: false
                }
            },

            {

                $set: {
                    emailDispatch: dispatch
                }
            },

            {

                returnDocument: "after",

                runValidators: true
            }

        )
            .select("emailDispatch")
            .lean();

    if (!reserved) {

        throw factoryEmailPreviewError(

            409,

            "O pedido foi alterado ou já possui um envio registrado."
        );
    }

    return reserved.emailDispatch;
}

async function transitionFactoryOrderDispatch({

    storeId,

    supplierId,

    orderId,

    claimId,

    from,

    to,

    providerId = "",

    errorCode = ""

}) {

    const FactoryOrder =
        require("../../models/factoryOrders");

    const allowed = {

        reserved: [
            "sending",
            "rejected"
        ],

        sending: [
            "accepted",
            "uncertain",
            "rejected"
        ],

        accepted: [],

        uncertain: [],

        rejected: []
    };

    if (

        !Object.hasOwn(allowed, from) ||

        !allowed[from].includes(to)

    ) {

        throw factoryEmailPreviewError(

            409,

            "Transição de envio não permitida."
        );
    }

    if (

        ![storeId, supplierId, orderId]
            .every(value =>
                /^[a-f0-9]{24}$/i.test(
                    String(value || "")
                )
            ) ||

        !/^[a-f0-9-]{36}$/i
            .test(claimId || "")

    ) {

        throw factoryEmailPreviewError(

            400,

            "Identificadores de envio inválidos."
        );
    }

    if (

        typeof providerId !== "string" ||

        providerId.length > 200 ||

        !/^[a-zA-Z0-9_-]*$/.test(providerId) ||

        typeof errorCode !== "string" ||

        errorCode.length > 100 ||

        !/^[a-zA-Z0-9_-]*$/.test(errorCode)

    ) {

        throw factoryEmailPreviewError(

            400,

            "Resultado do provedor inválido."
        );
    }

    if (to === "accepted" && !providerId) {

        throw factoryEmailPreviewError(

            400,

            "Identificador do provedor obrigatório."
        );
    }

    const update = {

        "emailDispatch.status":
            to,

        "emailDispatch.updatedAt":
            new Date()
    };

    if (to === "accepted") {

        update["emailDispatch.providerId"] =
            providerId;

        update["emailDispatch.acceptedAt"] =
            new Date();

        update["emailDispatch.errorCode"] =
            "";
    }

    if (
        to === "uncertain" ||
        to === "rejected"
    ) {

        update["emailDispatch.errorCode"] =

            errorCode || "UNKNOWN";

        update["emailDispatch.safeToRelease"] =

            from === "reserved" &&

            to === "rejected";

    }

    const updated =
        await FactoryOrder.findOneAndUpdate(

            {

                _id: orderId,

                store: storeId,

                supplier: supplierId,

                "emailDispatch.claimId":
                    claimId,

                "emailDispatch.status":
                    from
            },

            {

                $set: update
            },

            {

                returnDocument: "after",

                runValidators: true
            }

        )
            .select("emailDispatch")
            .lean();

    if (!updated) {

        throw factoryEmailPreviewError(

            409,

            "O estado do envio foi alterado."
        );
    }

    return updated.emailDispatch;
}

module.exports = { reserveFactoryOrderDispatch, transitionFactoryOrderDispatch };


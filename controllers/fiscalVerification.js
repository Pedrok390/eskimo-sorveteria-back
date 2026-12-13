"use strict";

const {

    fiscalVerificationAudit

} = require(
    "../services/fiscal/verificationAudit"
);

const {

    verificationRead

} = require(
    "../services/fiscal/verificationRead"
);

// =====================================
// ERROS PUBLICOS CONTROLADOS
// =====================================

const ERRORS = Object.freeze({

    FISCAL_AUDIT_ID_INVALID: [
        400, "Identificador invalido."
    ],

    FISCAL_AUDIT_INPUT_INVALID: [
        400, "Dados da verificacao invalidos."
    ],

    FISCAL_AUDIT_EVIDENCE_DATE_INVALID: [
        400, "Data da conferencia invalida."
    ],

    FISCAL_AUDIT_FORBIDDEN: [
        403, "Usuario sem permissao."
    ],

    FISCAL_ISSUER_NOT_FOUND: [
        409, "Configure os dados fiscais primeiro."
    ],

    FISCAL_CERTIFICATE_NOT_FOUND: [
        409, "Cadastre o certificado digital primeiro."
    ],

    FISCAL_SNAPSHOT_CHANGED: [
        409, "Cadastro alterado. Atualize a pagina."
    ],

    FISCAL_AUDIT_BUSY: [
        409, "Existe uma verificacao em andamento."
    ],

    FISCAL_VERIFICATION_BUSY: [
        409, "Existe uma verificacao em andamento."
    ],

    FISCAL_APPROVAL_ENVIRONMENT_REQUIRED: [
        503, "Verificacao fiscal indisponivel neste ambiente."
    ]
});

function fail(code) {

    throw Object.assign(
        new Error(code),
        { code }
    );
}

function handleError(error, res) {

    const known = Object.hasOwn(
        ERRORS,
        error?.code
    )
        ? ERRORS[error.code]
        : null;

    const [status, message] = known || [

        503,

        "Nao foi possivel concluir a operacao fiscal."
    ];

    // Nunca retornar detalhes internos,
    // mensagens nativas ou stack traces.

    return res.status(status).json({

        message
    });
}

// =====================================
// VALIDAR CONTEXTO AUTORIZADO
// =====================================

function context(req) {

    const user = req.currentUser;
    const store = req.store;

    if (
        !user ||
        user.role !== "owner" ||
        user.active !== true ||
        !store ||
        store.active !== true
    ) {
        fail("FISCAL_AUDIT_FORBIDDEN");
    }

    const actorId = String(user._id);
    const storeId = String(store._id);

    if (
        !Array.isArray(store.owners) ||

        !store.owners.some(
            owner => String(owner) === actorId
        )
    ) {
        fail("FISCAL_AUDIT_FORBIDDEN");
    }

    return {

        actorId,
        storeId
    };
}

// =====================================
// VALIDAR CORPO DA REQUISICAO
// =====================================

function validateBody(body, allowed) {

    if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body) ||
        Object.keys(body).some(
            key => !allowed.includes(key)
        )
    ) {
        fail("FISCAL_AUDIT_INPUT_INVALID");
    }
}

// =====================================
// CRIAR CONTROLLERS
// =====================================

function createFiscalVerificationControllers({

    auditService,
    readService

}) {

    function handler(operation) {

        return async (req, res) => {

            res.set("Cache-Control", "no-store");

            try {

                const authorized = context(req);

                return await operation(
                    req,
                    res,
                    authorized
                );

            } catch (error) {

                return handleError(error, res);
            }
        };
    }

    // ---------------------------------
    // CONSULTAR SITUACAO
    // ---------------------------------

    const getStatus = handler(

        async (req, res, authorized) => {

            const result =
                await readService.getStatus(
                    authorized.storeId
                );

            return res.status(200).json({

                verification: result
            });
        }
    );

    // ---------------------------------
    // CONSULTAR HISTORICO
    // ---------------------------------

    const getHistory = handler(

        async (req, res, authorized) => {

            const result =
                await readService.getHistory(
                    authorized.storeId
                );

            return res.status(200).json(result);
        }
    );

    // ---------------------------------
    // VERIFICACAO AUTOMATICA
    // ---------------------------------

    const runAutomatic = handler(

        async (req, res, authorized) => {

            validateBody(req.body ?? {}, []);

            const result =
                await auditService.runAutomatic(
                    authorized
                );

            return res.status(201).json({

                audit: result
            });
        }
    );

    // ---------------------------------
    // CONFERENCIA MANUAL
    // ---------------------------------

    const recordManual = handler(

        async (req, res, authorized) => {

            validateBody(req.body, [

                "kind",

                "outcome",

                "evidenceAt",

                "expectedIssuerRevision"
            ]);

            const result =
                await auditService.recordManual({

                    ...authorized,

                    kind: req.body.kind,

                    outcome: req.body.outcome,

                    evidenceAt: req.body.evidenceAt,

                    expectedIssuerRevision:
                        req.body.expectedIssuerRevision
                });

            return res.status(201).json({

                audit: result
            });
        }
    );

    return {

        getStatus,
        getHistory,
        runAutomatic,
        recordManual
    };
}

// =====================================
// CONTROLLERS DEFINITIVOS
// =====================================

module.exports = {

    createFiscalVerificationControllers,

    ...createFiscalVerificationControllers({

        auditService: fiscalVerificationAudit,

        readService: verificationRead
    })
};

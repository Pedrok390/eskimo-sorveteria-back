"use strict";

const mongoose = require("mongoose");

const {
    isApprovalEnvironment
} = require("../../config/environment");

const FiscalVerificationAudit = require(
    "../../models/fiscalVerificationAudits"
);

const {
    readSnapshot,
    serializeAudit
} = require("./verificationAudit");

const {
    matchesVerificationSnapshot
} = require("./verificationSnapshot");

// =====================================
// CONFIGURACOES
// =====================================

const KINDS = Object.freeze([
    "automatic",
    "registration_cisc",
    "credential_homologation_ccc",
    "credential_production_ccc"
]);

const HISTORY_LIMIT = 20;

const {

    evaluateVerificationValidity

} = require("./verificationValidity");

function fail(code) {
    throw Object.assign(
        new Error(code),
        { code }
    );
}

function normalizeStoreId(value) {

    if (
        typeof value !== "string" ||
        !/^[a-f0-9]{24}$/i.test(value)
    ) {
        fail("FISCAL_AUDIT_ID_INVALID");
    }

    return value.toLowerCase();
}

// =====================================
// SERVICO DE LEITURA
// =====================================

function createVerificationReadService({

    guard,
    snapshotReader,
    latestReader,
    historyReader

}) {

    async function currentSnapshot(storeId) {

        try {

            return await snapshotReader(
                storeId,
                true
            );

        } catch (error) {

            if (
                error.code ===
                "FISCAL_ISSUER_NOT_FOUND"
            ) {
                return null;
            }

            if (
                error.code !==
                "FISCAL_CERTIFICATE_NOT_FOUND"
            ) {
                throw error;
            }

            // Permitir conferencia cadastral
            // antes de cadastrar o certificado.

            try {

                return await snapshotReader(
                    storeId,
                    false
                );

            } catch (fallbackError) {

                if (
                    fallbackError.code ===
                    "FISCAL_ISSUER_NOT_FOUND"
                ) {
                    return null;
                }

                throw fallbackError;
            }
        }
    }

    // ---------------------------------
    // CONSULTAR SITUACAO
    // ---------------------------------

    async function getStatus(inputStoreId) {

        guard();

        const storeId =
            normalizeStoreId(inputStoreId);

        const records = await Promise.all(

            KINDS.map(kind =>
                latestReader(storeId, kind)
            )
        );

        const snapshot =
            await currentSnapshot(storeId);

        guard();

        const checks = {};

        const now = Date.now();

        KINDS.forEach((kind, index) => {

            const record = records[index];

            const matches = Boolean(

                record &&
                snapshot &&

                matchesVerificationSnapshot(
                    record,
                    snapshot
                )
            );

            checks[kind] = {

                recorded: Boolean(record),

                matchesCurrentSnapshot: matches,

                validity:
                    evaluateVerificationValidity({

                        kind,

                        record,

                        snapshot,

                        matches,

                        now
                    }),

                status: !record
                    ? "pending"
                    : !matches
                        ? "outdated"
                        : record.outcome,

                latest: record
                    ? serializeAudit(record)
                    : null
            };
        });

        return {

            storeId,

            environment: "homologation",

            documentModel: 65,

            issuerConfigured: Boolean(snapshot),

            certificateConfigured: Boolean(
                snapshot?.certificateRevision
            ),

            issuerRevision:
                snapshot?.issuerRevision ?? null,

            certificateRevision:
                snapshot?.certificateRevision ?? null,

            checks,

            emissionEnabled: false,

            usableForEmission: false,

            checkedAt: new Date(now).toISOString()
        };
    }

    // ---------------------------------
    // CONSULTAR HISTORICO
    // ---------------------------------

    async function getHistory(inputStoreId) {

        guard();

        const storeId =
            normalizeStoreId(inputStoreId);

        const records = await historyReader(

            storeId,

            HISTORY_LIMIT
        );

        const snapshot =
            await currentSnapshot(storeId);

        guard();

        return {

            storeId,

            limit: HISTORY_LIMIT,

            history: records
                .slice(0, HISTORY_LIMIT)
                .map(record => ({

                    ...serializeAudit(record),

                    matchesCurrentSnapshot:
                        Boolean(

                            snapshot &&

                            matchesVerificationSnapshot(
                                record,
                                snapshot
                            )
                        )
                })),

            emissionEnabled: false
        };
    }

    return Object.freeze({

        getStatus,
        getHistory
    });
}

// =====================================
// DEPENDENCIAS REAIS
// =====================================

function guard() {

    if (
        !isApprovalEnvironment(
            mongoose.connection,
            "FISCAL_CERTIFICATE_TEST_ENABLED"
        )
    ) {
        fail("FISCAL_APPROVAL_ENVIRONMENT_REQUIRED");
    }
}

const verificationRead =
    createVerificationReadService({

        guard,

        snapshotReader: readSnapshot,

        latestReader(storeId, kind) {

            return FiscalVerificationAudit.findOne({

                store: storeId,

                kind

            }).sort({

                createdAt: -1,

                _id: -1

            }).lean();
        },

        historyReader(storeId, limit) {

            return FiscalVerificationAudit.find({

                store: storeId

            }).sort({

                createdAt: -1,

                _id: -1

            }).limit(limit).lean();
        }
    });

module.exports = {

    createVerificationReadService,

    verificationRead
};


"use strict";

const crypto = require("node:crypto");

const bcrypt = require("bcryptjs");

const User = require("../../models/users");
const Store = require("../../models/stores");

const {
    normalizeEmail,
    generateTemporaryPassword,
    hashTemporaryPassword,
    matchesTemporaryPassword,
    versionQuery,
    issueSession
} = require("./managementSession");

const {
    getEmployeeEmailConfiguration,
    sendEmployeeInvitation
} = require("./employeeInvitationEmail");

const RECOVERY_TTL = 15 * 60 * 1000;
const COOLDOWN = 60 * 1000;
const WINDOW = 60 * 60 * 1000;

function fail(code) {
    throw Object.assign(
        new Error(code),
        { code }
    );
}

function createEmployeeRecoveryService({

    userModel = User,
    storeModel = Store,

    beforeSend = () =>
        getEmployeeEmailConfiguration(userModel.db),

    sendInvitation = invitation =>
        sendEmployeeInvitation({
            connection: userModel.db,
            invitation
        })

} = {}) {

    async function findEmployee(email) {
        const normalized = normalizeEmail(email);

        if (!normalized) return null;

        const users = await userModel.find({
            email: normalized,
            role: "employee",
            active: true
        }).collation({
            locale: "en",
            strength: 2
        }).select(
            "+authVersion +passwordRecovery " +
            "+recoveryRequestVersion +recoveryWindowStartedAt " +
            "+recoveryRequestCount +recoveryLastRequestedAt"
        ).limit(2);

        return users.length === 1
            ? users[0]
            : null;
    }

    async function requestRecovery(email) {

        const user = await findEmployee(email);

        if (!user) return;

        const store = await storeModel.findOne({
            _id: user.store,
            active: true
        }).lean();

        if (!store) return;

        await beforeSend();

        const now = Date.now();

        const last =
            user.recoveryLastRequestedAt?.getTime() || 0;

        if (now - last < COOLDOWN) return;

        const previousWindow =
            user.recoveryWindowStartedAt?.getTime() || 0;

        const sameWindow =
            now - previousWindow < WINDOW;

        const count = sameWindow
            ? user.recoveryRequestCount || 0
            : 0;

        if (count >= 3) return;

        const code = generateTemporaryPassword();

        const hash = await hashTemporaryPassword(code);

        const requestId = crypto.randomUUID();

        const version = user.authVersion ?? 0;

        const requestVersion =
            user.recoveryRequestVersion ?? 0;

        const claimed = await userModel.findOneAndUpdate({

            _id: user._id,
            active: true,
            role: "employee",
            store: store._id,

            $and: [
                versionQuery("authVersion", version),

                versionQuery(
                    "recoveryRequestVersion",
                    requestVersion
                )
            ]

        }, {

            $set: {
                recoveryLastRequestedAt: new Date(now),

                recoveryWindowStartedAt: new Date(
                    sameWindow ? previousWindow : now
                ),

                recoveryRequestCount: count + 1,

                passwordRecovery: {
                    id: requestId,
                    hash,
                    status: "sending",
                    attempts: 0,
                    expiresAt: null
                }
            },

            $inc: {
                recoveryRequestVersion: 1
            }

        }, {
            returnDocument: "after",
            runValidators: true
        });

        if (!claimed) return;

        let sent = false;

        try {
            sent = await sendInvitation({
                name: user.name,
                email: user.email,
                storeName: store.name,
                temporaryPassword: code,
                recovery: true,
                reset: true
            }) === true;
        } catch {
            sent = false;
        }

        // A solicitacao nao modifica a senha
        // atual nem revoga a sessao existente.

        await userModel.updateOne({

            _id: user._id,
            active: true,
            role: "employee",
            store: store._id,

            ...versionQuery("authVersion", version),

            "passwordRecovery.id": requestId,
            "passwordRecovery.status": "sending"

        }, {

            $set: {
                "passwordRecovery.status":
                    sent ? "sent" : "failed",

                "passwordRecovery.expiresAt":
                    sent
                        ? new Date(Date.now() + RECOVERY_TTL)
                        : null
            }
        });
    }

    async function verifyRecovery(email, code) {

        if (
            typeof code !== "string" ||
            !/^\d{6}$/.test(code)
        ) {
            fail("RECOVERY_CODE_INVALID");
        }

        const user = await findEmployee(email);

        const recovery = user?.passwordRecovery;

        if (
            !recovery ||
            recovery.status !== "sent"
        ) {
            fail("RECOVERY_CODE_INVALID");
        }

        const store = await storeModel.findOne({
            _id: user.store,
            active: true
        }).lean();

        if (!store) {
            fail("RECOVERY_CODE_INVALID");
        }

        const filter = {

            _id: user._id,
            role: "employee",
            active: true,
            store: store._id,

            ...versionQuery(
                "authVersion",
                user.authVersion ?? 0
            ),

            "passwordRecovery.id": recovery.id,
            "passwordRecovery.status": "sent",

            "passwordRecovery.expiresAt": {
                $gt: new Date()
            }
        };

        const consumed = await userModel.findOneAndUpdate({

            ...filter,

            "passwordRecovery.attempts": {
                $lt: 5
            }

        }, {
            $inc: {
                "passwordRecovery.attempts": 1
            }
        }, {
            returnDocument: "after"
        }).select("+passwordRecovery");

        if (
            !consumed ||
            !await matchesTemporaryPassword(code, {
                password: consumed.passwordRecovery.hash,
                temporaryPasswordFormat: "numeric_v1"
            })
        ) {
            fail("RECOVERY_CODE_INVALID");
        }

        // Somente apos verificar o codigo:
        // revogar senha e tokens anteriores
        // e iniciar a troca obrigatoria.

        // A credencial de recuperacao ja foi
        // comprovada. Substituir a senha anterior
        // por um segredo aleatorio desconhecido.

        const unusablePasswordHash = await bcrypt.hash(

            crypto.randomBytes(32).toString("base64url"),

            12
        );

        const updated = await userModel.findOneAndUpdate({

            ...filter,

            "passwordRecovery.expiresAt": {
                $gt: new Date()
            }

        }, {

            $set: {
                password: unusablePasswordHash,

                temporaryPasswordFormat: "recovery_verified",
                temporaryPasswordAttempts: 0,
                mustChangePassword: true,
                invitationStatus: "sent",
                temporaryPasswordIssuedAt: new Date(),

                temporaryPasswordExpiresAt:
                    consumed.passwordRecovery.expiresAt,

                passwordRecovery: null
            },

            $inc: {
                authVersion: 1
            }

        }, {
            returnDocument: "after",
            runValidators: true
        }).select(
            "+authVersion +temporaryPasswordExpiresAt"
        );

        if (!updated) {
            fail("RECOVERY_CODE_INVALID");
        }

        return issueSession(updated);
    }

    return Object.freeze({
        requestRecovery,
        verifyRecovery
    });
}

module.exports = {
    createEmployeeRecoveryService
};

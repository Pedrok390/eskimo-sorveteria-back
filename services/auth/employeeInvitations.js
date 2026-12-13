
"use strict";

const mongoose = require("mongoose");

const bcrypt = require("bcryptjs");

const User = require("../../models/users");

const Store = require("../../models/stores");

const {

    TEMPORARY_PASSWORD_TTL_MS,

    normalizeEmail,

    generateTemporaryPassword,
    hashTemporaryPassword,
    versionQuery,
    serializeUser

} = require("./managementSession");

const {

    getEmployeeEmailConfiguration,

    sendEmployeeInvitation

} = require("./employeeInvitationEmail");

const SEND_LEASE_MS =
    5 * 60 * 1000;

function fail(code) {

    throw Object.assign(

        new Error(code),

        { code }
    );
}

function normalizeEmployeeInput(input) {

    if (

        !input ||

        typeof input !== "object" ||

        Array.isArray(input) ||

        Object.keys(input).some(key =>

            !["name", "email", "storeId"].includes(key)
        )

    ) {

        fail("EMPLOYEE_INPUT_INVALID");
    }

    const name =

        typeof input.name === "string"

            ? input.name.trim()

            : "";

    const email =
        normalizeEmail(input.email);

    if (

        name.length < 2 ||

        name.length > 120 ||

        /[\x00-\x1F\x7F]/.test(name) ||

        !email ||

        typeof input.storeId !== "string" ||

        !mongoose.isValidObjectId(input.storeId)

    ) {

        fail("EMPLOYEE_INPUT_INVALID");
    }

    return {

        name,

        email,

        storeId: input.storeId
    };
}

function createEmployeeInvitationService({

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

    // =====================================
    // AUTORIZACAO POR UNIDADE
    // =====================================

    function assertOwner(actor) {

        if (

            actor?.role !== "owner" ||

            actor.active !== true ||

            !mongoose.isValidObjectId(actor._id)

        ) {

            fail("EMPLOYEE_PERMISSION_DENIED");
        }
    }

    async function ownedStore(actor, storeId) {

        assertOwner(actor);

        if (!mongoose.isValidObjectId(storeId)) {

            fail("EMPLOYEE_INPUT_INVALID");
        }

        const store = await storeModel.findOne({

            _id: storeId,

            owners: actor._id,

            active: true

        }).lean();

        if (!store) {

            fail("EMPLOYEE_PERMISSION_DENIED");
        }

        return store;
    }

    // =====================================
    // CONFERIR INDICE UNICO DE E-MAIL
    // =====================================

    async function assertEmailIndex() {

        const indexes =
            await userModel.collection.indexes();

        const valid = indexes.some(index =>

            index.unique === true &&

            index.sparse !== true &&

            !index.partialFilterExpression &&

            Object.keys(index.key).length === 1 &&

            index.key.email === 1
        );

        if (!valid) {

            fail("EMPLOYEE_EMAIL_INDEX_REQUIRED");
        }
    }

    // =====================================
    // FINALIZAR ENVIO
    // =====================================

    async function deliver({

        user,

        store,

        temporaryPassword,

        reset

    }) {

        const filter = {

            _id: user._id,

            role: "employee",

            active: true,

            store: store._id,

            authVersion: user.authVersion,

            mustChangePassword: true,

            invitationStatus: "sending"
        };

        let delivered = false;

        try {

            delivered = await sendInvitation({

                name: user.name,

                email: user.email,

                storeName: store.name,

                temporaryPassword,

                reset

            }) === true;

        } catch {

            delivered = false;
        }

        const updated = await userModel.findOneAndUpdate(

            filter,

            {

                $set: {

                    invitationStatus:

                        delivered ? "sent" : "failed",

                    temporaryPasswordExpiresAt:

                        delivered

                            ? new Date(

                                Date.now() +

                                TEMPORARY_PASSWORD_TTL_MS
                            )

                            : null
                }

            },

            {

                returnDocument: "after",

                runValidators: true
            }
        );

        if (!updated) {

            // A conta mudou enquanto o e-mail
            // estava sendo enviado.
            // Nao reativar credenciais antigas.

            fail("EMPLOYEE_INVITATION_CONFLICT");
        }

        return {

            employee: serializeUser(updated),

            emailSent: delivered
        };
    }

    // =====================================
    // CADASTRAR FUNCIONARIO
    // =====================================

    async function createEmployee({ actor, input }) {

        assertOwner(actor);

        const data =
            normalizeEmployeeInput(input);

        const store =
            await ownedStore(actor, data.storeId);

        await beforeSend();

        await assertEmailIndex();

        // Detectar contas antigas cadastradas
        // com letras maiusculas.

        const existing = await userModel.findOne({

            email: data.email

        }).collation({

            locale: "en",

            strength: 2
        });

        if (existing) {

            fail("EMPLOYEE_EMAIL_ALREADY_EXISTS");
        }

        const temporaryPassword =
            generateTemporaryPassword();

        const password =
            await hashTemporaryPassword(temporaryPassword);

        let user;

        try {

            user = await userModel.create({

                name: data.name,

                email: data.email,

                password,

                role: "employee",

                store: store._id,

                active: true,

                mustChangePassword: true,

                invitationStatus: "sending",
                temporaryPasswordFormat: "numeric_v1",
                temporaryPasswordAttempts: 0,
                passwordRecovery: null,
                temporaryPasswordIssuedAt: new Date(),

                // Nao permitir login antes da
                // confirmacao do envio.

                temporaryPasswordExpiresAt: null,

                authVersion: 0
            });

        } catch (error) {

            if (error.code === 11000) {

                fail("EMPLOYEE_EMAIL_ALREADY_EXISTS");
            }

            throw error;
        }

        return deliver({

            user,

            store,

            temporaryPassword,

            reset: false
        });
    }

    // =====================================
    // REDEFINIR SENHA TEMPORARIA
    // =====================================

    async function resetTemporaryPassword({

        actor,

        userId,

        storeId

    }) {

        const store =
            await ownedStore(actor, storeId);

        if (

            typeof userId !== "string" ||

            !mongoose.isValidObjectId(userId)

        ) {

            fail("EMPLOYEE_INPUT_INVALID");
        }

        await beforeSend();

        const filter = {

            _id: userId,

            role: "employee",

            store: store._id,

            active: true
        };

        const current =

            await userModel.findOne(filter)

                .select(

                    "+authVersion +temporaryPasswordIssuedAt"
                );

        if (!current) {

            fail("EMPLOYEE_NOT_FOUND");
        }

        const sending =

            current.invitationStatus === "sending" &&

            current.temporaryPasswordIssuedAt &&

            new Date(

                current.temporaryPasswordIssuedAt

            ).getTime() > Date.now() - SEND_LEASE_MS;

        if (sending) {

            fail("EMPLOYEE_INVITATION_BUSY");
        }

        const temporaryPassword =
            generateTemporaryPassword();

        const password =
            await hashTemporaryPassword(temporaryPassword);

        const version =
            current.authVersion ?? 0;

        const versionFilter = version === 0

            ? {

                $or: [

                    { authVersion: 0 },

                    { authVersion: { $exists: false } }
                ]
            }

            : { authVersion: version };

        const user = await userModel.findOneAndUpdate({

            ...filter,

            ...versionFilter

        }, {

            $set: {

                password,

                mustChangePassword: true,

                invitationStatus: "sending",
                temporaryPasswordFormat: "numeric_v1",
                temporaryPasswordAttempts: 0,
                passwordRecovery: null,
                temporaryPasswordIssuedAt: new Date(),

                temporaryPasswordExpiresAt: null
            },

            $inc: {

                authVersion: 1
            }

        }, {

            returnDocument: "after",

            runValidators: true

        }).select("+authVersion");

        if (!user) {

            fail("EMPLOYEE_INVITATION_CONFLICT");
        }

        return deliver({

            user,

            store,

            temporaryPassword,

            reset: true
        });
    }

    async function updateEmployee({
        actor,
        userId,
        input
    }) {

        assertOwner(actor);

        const data = normalizeEmployeeInput(input);

        const store = await ownedStore(
            actor,
            data.storeId
        );

        if (
            typeof userId !== "string" ||
            !mongoose.isValidObjectId(userId)
        ) {
            fail("EMPLOYEE_INPUT_INVALID");
        }

        const filter = {
            _id: userId,
            role: "employee",
            store: store._id
        };

        const current = await userModel.findOne(filter)
            .select(
                "+authVersion +temporaryPasswordIssuedAt"
            );

        if (!current) {
            fail("EMPLOYEE_NOT_FOUND");
        }

        const emailChanged =
            normalizeEmail(current.email) !== data.email;

        // Alterar somente o nome nao modifica
        // a senha nem a versao da sessao.

        if (!emailChanged) {

            const updated =
                await userModel.findOneAndUpdate({

                    ...filter,
                    email: current.email

                }, {

                    $set: {
                        name: data.name
                    }

                }, {

                    returnDocument: "after",
                    runValidators: true
                });

            if (!updated) {
                fail("EMPLOYEE_INVITATION_CONFLICT");
            }

            return {
                employee: serializeUser(updated),
                emailChanged: false,
                emailSent: null
            };
        }

        // Para trocar o e-mail, a conta precisa
        // estar ativa e o envio configurado.

        if (current.active !== true) {
            fail("EMPLOYEE_NOT_FOUND");
        }

        await beforeSend();

        await assertEmailIndex();

        const existing = await userModel.findOne({

            email: data.email,

            _id: {
                $ne: current._id
            }

        }).collation({
            locale: "en",
            strength: 2
        });

        if (existing) {
            fail("EMPLOYEE_EMAIL_ALREADY_EXISTS");
        }

        if (

            current.invitationStatus === "sending" &&

            current.temporaryPasswordIssuedAt &&

            new Date(
                current.temporaryPasswordIssuedAt
            ).getTime() > Date.now() - SEND_LEASE_MS

        ) {
            fail("EMPLOYEE_INVITATION_BUSY");
        }

        const temporaryPassword =
            generateTemporaryPassword();

        const password =
            await hashTemporaryPassword(
                temporaryPassword
            );

        let updated;

        try {

            updated = await userModel.findOneAndUpdate({

                ...filter,

                active: true,

                email: current.email,

                ...versionQuery(
                    "authVersion",
                    current.authVersion ?? 0
                )

            }, {

                $set: {

                    name: data.name,
                    email: data.email,
                    password,

                    mustChangePassword: true,

                    invitationStatus: "sending",

                    temporaryPasswordFormat:
                        "numeric_v1",

                    temporaryPasswordAttempts: 0,

                    temporaryPasswordIssuedAt:
                        new Date(),

                    temporaryPasswordExpiresAt: null,

                    passwordRecovery: null
                },

                $inc: {
                    authVersion: 1
                }

            }, {

                returnDocument: "after",
                runValidators: true

            }).select("+authVersion");

        } catch (error) {

            if (error.code === 11000) {
                fail("EMPLOYEE_EMAIL_ALREADY_EXISTS");
            }

            throw error;
        }

        if (!updated) {
            fail("EMPLOYEE_INVITATION_CONFLICT");
        }

        const result = await deliver({
            user: updated,
            store,
            temporaryPassword,
            reset: true
        });

        return {
            ...result,
            emailChanged: true
        };
    }

    return Object.freeze({

        createEmployee,

        resetTemporaryPassword,

        updateEmployee
    });
}

module.exports = {

    normalizeEmployeeInput,

    createEmployeeInvitationService
};

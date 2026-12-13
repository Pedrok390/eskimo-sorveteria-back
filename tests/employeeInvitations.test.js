
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const crypto = require("node:crypto");

const bcrypt = require("bcryptjs");

const mongoose = require("mongoose");

const {

    normalizeEmployeeInput,

    createEmployeeInvitationService

} = require("../services/auth/employeeInvitations");

const {

    buildInvitationEmail,

    getEmployeeEmailConfiguration

} = require("../services/auth/employeeInvitationEmail");

const {

    temporaryPasswordValid,
    matchesTemporaryPassword,
    issueSession,

    sessionAllowed

} = require("../services/auth/managementSession");

const {

    isApprovalEnvironment,

    isFiscalApprovalConfiguration

} = require("../config/environment");

function fixture() {

    return {

        name: "Funcionario Teste",

        email: "funcionario@example.invalid",

        storeId: "111111111111111111111111"
    };
}

test("Cadastro normaliza nome e e-mail", () => {

    assert.deepEqual(

        normalizeEmployeeInput({

            ...fixture(),

            name: " Funcionario Teste ",

            email: " FUNCIONARIO@EXAMPLE.INVALID "

        }),

        fixture()
    );
});

test("Cadastro nao aceita senha escolhida pelo proprietario", () => {

    assert.throws(

        () => normalizeEmployeeInput({

            ...fixture(),

            password: "senha-manual"
        }),

        { code: "EMPLOYEE_INPUT_INVALID" }
    );
});

test("Cadastro nao permite definir perfil de proprietario", () => {

    assert.throws(

        () => normalizeEmployeeInput({

            ...fixture(),

            role: "owner"
        }),

        { code: "EMPLOYEE_INPUT_INVALID" }
    );
});

test("Cadastro exige unidade valida", () => {

    assert.throws(

        () => normalizeEmployeeInput({

            ...fixture(),

            storeId: "invalido"
        }),

        { code: "EMPLOYEE_INPUT_INVALID" }
    );
});

test("Nome nao aceita quebras de linha", () => {

    assert.throws(

        () => normalizeEmployeeInput({

            ...fixture(),

            name: "Funcionario\nTeste"
        }),

        { code: "EMPLOYEE_INPUT_INVALID" }
    );
});

test("E-mail contem credenciais e instrucoes de acesso", () => {

    const message = buildInvitationEmail({

        name: "Funcionario Teste",

        email: "funcionario@example.invalid",

        storeName: "Loja Teste",

        temporaryPassword: "senha-ficticia-123456789",

        loginUrl: "https://example.invalid/signin",

        from: "teste@example.invalid"
    });

    assert.equal(

        message.to,

        "funcionario@example.invalid"
    );

    assert.match(message.text, /senha-ficticia-123456789/);

    assert.match(message.text, /24 horas/);

    assert.match(message.text, /example\.invalid\/signin/);

    assert.equal(Object.hasOwn(message, "html"), false);
});

test("Ambiente de desenvolvimento nao envia e-mail real", () => {

    assert.throws(

        () => getEmployeeEmailConfiguration(null),

        { code: "EMPLOYEE_EMAIL_DISABLED" }
    );
});

test(

    "Cadastro de funcionarios no MongoDB isolado",

    {

        skip:

            process.env.EMPLOYEE_INVITATION_DB_TEST
                !== "true",

        timeout: 120000
    },

    async t => {

        require("dotenv").config({

            quiet: true
        });

        assert.equal(

            isFiscalApprovalConfiguration(),

            true
        );

        assert.equal(

            process.env.EMPLOYEE_EMAIL_ENABLED,

            "false"
        );

        process.env.JWT_SECRET =
            crypto.randomBytes(48).toString("hex");

        mongoose.set("autoIndex", false);
        mongoose.set("autoCreate", false);

        const User = require("../models/users");

        const Store = require("../models/stores");

        await mongoose.connect(

            process.env.MONGODB_URI,

            {

                autoCreate: false,

                autoIndex: false,

                serverSelectionTimeoutMS: 5000
            }
        );

        const connection = mongoose.connection;

        function guard() {

            assert.equal(

                isApprovalEnvironment(

                    connection,

                    "PDV_TEST_ENABLED"
                ),

                true
            );
        }

        const runId =
            crypto.randomBytes(12).toString("hex");

        const names = [

            "employee_invitation_user_test_" + runId,

            "employee_invitation_store_test_" + runId
        ];

        let cleanupAllowed = false;

        try {

            guard();

            for (const name of names) {

                assert.equal(

                    (

                        await connection.db.listCollections({

                            name

                        }).toArray()

                    ).length,

                    0
                );
            }

            cleanupAllowed = true;

            const userModel = connection.model(

                "EmployeeInvitationUser" + runId,

                User.schema.clone(),

                names[0]
            );

            const storeModel = connection.model(

                "EmployeeInvitationStore" + runId,

                Store.schema.clone(),

                names[1]
            );

            await userModel.createIndexes();

            await storeModel.createIndexes();

            const actor = {

                _id: new mongoose.Types.ObjectId(),

                role: "owner",

                active: true
            };

            const otherOwner = {

                ...actor,

                _id: new mongoose.Types.ObjectId()
            };

            const store = await storeModel.create({

                name: "Unidade experimental",

                code: "TESTE-A",

                owners: [actor._id],

                active: true
            });

            const otherStore = await storeModel.create({

                name: "Outra unidade",

                code: "TESTE-B",

                owners: [otherOwner._id],

                active: true
            });

            const input = {

                ...fixture(),

                storeId: String(store._id)
            };

            let captured = [];

            let sendFails = false;

            const service =
                createEmployeeInvitationService({

                    userModel,

                    storeModel,

                    beforeSend() {

                        guard();
                    },

                    async sendInvitation(invitation) {

                        guard();

                        captured.push(invitation);

                        if (sendFails) {

                            throw new Error("Falha simulada");
                        }

                        return true;
                    }
                });

            async function readUser(id) {

                return userModel.findById(id)

                    .select(

                        "+password +authVersion +temporaryPasswordExpiresAt +temporaryPasswordFormat"
                    );
            }

            let original;

            await t.test(

                "Cadastro envia convite e armazena somente hash",

                async () => {

                    original = await service.createEmployee({

                        actor,

                        input
                    });

                    assert.equal(original.emailSent, true);

                    assert.equal(

                        original.employee.invitationStatus,

                        "sent"
                    );

                    assert.equal(

                        original.employee.mustChangePassword,

                        true
                    );

                    assert.equal(captured.length, 1);

                    const user = await readUser(

                        original.employee._id
                    );

                    assert.notEqual(

                        user.password,

                        captured[0].temporaryPassword
                    );

                    assert.equal(

                        await matchesTemporaryPassword(captured[0].temporaryPassword, user),

                        true
                    );

                    assert.equal(

                        temporaryPasswordValid(user),

                        true
                    );

                    assert.equal(

                        Object.hasOwn(

                            original.employee,

                            "password"
                        ),

                        false
                    );
                }
            );

            assert.ok(original);

            await t.test(

                "E-mail duplicado bloqueado",

                async () => {

                    await assert.rejects(

                        () => service.createEmployee({

                            actor,

                            input: {

                                ...input,

                                email: input.email.toUpperCase()
                            }
                        }),

                        { code: "EMPLOYEE_EMAIL_ALREADY_EXISTS" }
                    );
                }
            );

            await t.test(

                "Funcionario nao cadastra outros funcionarios",

                async () => {

                    await assert.rejects(

                        () => service.createEmployee({

                            actor: {

                                ...actor,

                                role: "employee"
                            },

                            input
                        }),

                        { code: "EMPLOYEE_PERMISSION_DENIED" }
                    );
                }
            );

            await t.test(

                "Proprietario nao cadastra em outra unidade",

                async () => {

                    await assert.rejects(

                        () => service.createEmployee({

                            actor,

                            input: {

                                ...input,

                                storeId: String(otherStore._id)
                            }
                        }),

                        { code: "EMPLOYEE_PERMISSION_DENIED" }
                    );
                }
            );

            await t.test(

                "Convites simultaneos nao duplicam usuario",

                async () => {

                    const duplicateInput = {

                        ...input,

                        email: "concorrencia@example.invalid"
                    };

                    const results = await Promise.allSettled([

                        service.createEmployee({

                            actor,

                            input: duplicateInput
                        }),

                        service.createEmployee({

                            actor,

                            input: duplicateInput
                        })
                    ]);

                    assert.equal(

                        results.filter(

                            result => result.status === "fulfilled"

                        ).length,

                        1
                    );

                    const rejected = results.find(

                        result => result.status === "rejected"
                    );

                    assert.equal(

                        rejected.reason.code,

                        "EMPLOYEE_EMAIL_ALREADY_EXISTS"
                    );

                    assert.equal(

                        await userModel.countDocuments({

                            email: duplicateInput.email
                        }),

                        1
                    );
                }
            );

            await t.test(

                "Falha de envio deixa credencial inutilizavel",

                async () => {

                    sendFails = true;

                    try {

                        const result =
                            await service.createEmployee({

                                actor,

                                input: {

                                    ...input,

                                    email: "falha@example.invalid"
                                }
                            });

                        assert.equal(result.emailSent, false);

                        assert.equal(

                            result.employee.invitationStatus,

                            "failed"
                        );

                        const user = await readUser(

                            result.employee._id
                        );

                        assert.equal(

                            temporaryPasswordValid(user),

                            false
                        );

                        assert.throws(

                            () => issueSession(user),

                            /TEMPORARY_PASSWORD_EXPIRED/
                        );

                    } finally {

                        sendFails = false;
                    }
                }
            );

            await t.test(

                "Redefinicao revoga token e senha anteriores",

                async () => {

                    const id = original.employee._id;

                    const previous = await readUser(id);

                    const oldPassword =
                        captured[0].temporaryPassword;

                    const jwt = require("jsonwebtoken");

                    const token = jwt.verify(

                        issueSession(previous).token,

                        process.env.JWT_SECRET
                    );

                    const result =
                        await service.resetTemporaryPassword({

                            actor,

                            userId: id,

                            storeId: input.storeId
                        });

                    assert.equal(result.emailSent, true);

                    const current = await readUser(id);

                    assert.equal(

                        current.authVersion,

                        previous.authVersion + 1
                    );

                    assert.equal(

                        sessionAllowed(

                            current,

                            token,

                            "password_change"
                        ),

                        false
                    );

                    assert.equal(

                        await matchesTemporaryPassword(oldPassword, current),

                        false
                    );

                    assert.equal(

                        await matchesTemporaryPassword(captured.at(-1).temporaryPassword, current),

                        true
                    );
                }
            );


            // =====================================
            // PRIMEIRO ACESSO VIA HTTP
            // =====================================

            await t.test(

                "Fluxo HTTP completo de primeiro acesso",

                async () => {

                    guard();

                    const express = require("express");

                    const {

                        createManagementAuthentication

                    } = require(
                        "../controllers/managementAuthentication"
                    );

                    const {

                        createManagementAuth

                    } = require("../middlewares/auth");

                    const auth =
                        createManagementAuthentication({

                            userModel
                        });

                    const regularAuth =
                        createManagementAuth({

                            userModel
                        });

                    const restrictedAuth =
                        createManagementAuth({

                            userModel,

                            purpose: "password_change"
                        });

                    const app = express();

                    app.use(express.json());

                    app.post(

                        "/signin",

                        auth.login
                    );

                    app.get(

                        "/me",

                        regularAuth,

                        auth.getCurrentUser
                    );

                    app.post(

                        "/change-temporary-password",

                        restrictedAuth,

                        auth.changeTemporaryPassword
                    );

                    const server =
                        app.listen(0, "127.0.0.1");

                    try {

                        if (!server.listening) {

                            await new Promise(resolve =>

                                server.once("listening", resolve)
                            );
                        }

                        const base =
                            "http://127.0.0.1:" +

                            server.address().port;

                        async function request({

                            route,

                            method = "GET",

                            token,

                            body

                        }) {

                            const headers = {};

                            if (token) {

                                headers.Authorization =
                                    "Bearer " + token;
                            }

                            if (body !== undefined) {

                                headers["Content-Type"] =
                                    "application/json";
                            }

                            const response = await fetch(

                                base + route,

                                {

                                    method,

                                    headers,

                                    ...(body !== undefined

                                        ? {

                                            body:
                                                JSON.stringify(body)
                                        }

                                        : {})
                                }
                            );

                            return {

                                status: response.status,

                                data: await response.json()
                            };
                        }

                        const temporaryPassword =
                            captured.at(-1).temporaryPassword;

                        const permanentPassword =
                            crypto.randomBytes(24)
                                .toString("base64url");

                        // 1. Entrar com senha temporaria.

                        const login = await request({

                            route: "/signin",

                            method: "POST",

                            body: {

                                email: input.email,

                                password: temporaryPassword
                            }
                        });

                        assert.equal(login.status, 200);

                        assert.equal(

                            login.data.mustChangePassword,

                            true
                        );

                        const restrictedToken =
                            login.data.token;

                        // 2. Token restrito nao acessa
                        // nenhuma rota administrativa.

                        const blocked = await request({

                            route: "/me",

                            token: restrictedToken
                        });

                        assert.equal(blocked.status, 403);

                        // 3. Senha fraca rejeitada.

                        const shortPassword =
                            await request({

                                route: "/change-temporary-password",

                                method: "POST",

                                token: restrictedToken,

                                body: {

                                    newPassword: "123456"
                                }
                            });

                        assert.equal(

                            shortPassword.status,

                            400
                        );

                        // 4. Nao reutilizar senha temporaria.

                        const samePassword =
                            await request({

                                route: "/change-temporary-password",

                                method: "POST",

                                token: restrictedToken,

                                body: {

                                    newPassword: temporaryPassword
                                }
                            });

                        assert.equal(

                            samePassword.status,

                            400
                        );

                        // 5. Trocas simultaneas:
                        // apenas uma pode ser concluida.

                        const changes =
                            await Promise.all(

                                [1, 2].map(() => request({

                                    route: "/change-temporary-password",

                                    method: "POST",

                                    token: restrictedToken,

                                    body: {

                                        newPassword:
                                            permanentPassword
                                    }
                                }))
                            );

                        const successes = changes.filter(

                            item => item.status === 200
                        );

                        assert.equal(successes.length, 1);

                        const rejected = changes.find(

                            item => item.status !== 200
                        );

                        assert.ok(

                            [403, 409].includes(
                                rejected.status
                            )
                        );

                        const result = successes[0];

                        assert.equal(

                            result.data.mustChangePassword,

                            false
                        );

                        const regularToken =
                            result.data.token;

                        // 6. Acesso normal liberado.

                        const current =
                            await request({

                                route: "/me",

                                token: regularToken
                            });

                        assert.equal(current.status, 200);

                        assert.equal(

                            current.data.mustChangePassword,

                            false
                        );

                        assert.equal(

                            current.data._id,

                            original.employee._id
                        );

                        for (const field of [

                            "password",

                            "authVersion",

                            "temporaryPasswordExpiresAt",

                            "temporaryPasswordIssuedAt"

                        ]) {

                            assert.equal(

                                Object.hasOwn(
                                    current.data,
                                    field
                                ),

                                false
                            );
                        }

                        // 7. Senha temporaria revogada.

                        const oldLogin =
                            await request({

                                route: "/signin",

                                method: "POST",

                                body: {

                                    email: input.email,

                                    password: temporaryPassword
                                }
                            });

                        assert.equal(oldLogin.status, 401);

                        // 8. Token restrito nao funciona novamente.

                        const oldToken =
                            await request({

                                route: "/change-temporary-password",

                                method: "POST",

                                token: restrictedToken,

                                body: {

                                    newPassword:
                                        permanentPassword
                                }
                            });

                        assert.equal(oldToken.status, 403);

                        // 9. Entrar com a senha definitiva.

                        const regularLogin =
                            await request({

                                route: "/signin",

                                method: "POST",

                                body: {

                                    email: input.email,

                                    password: permanentPassword
                                }
                            });

                        assert.equal(regularLogin.status, 200);

                        assert.equal(

                            regularLogin.data.mustChangePassword,

                            false
                        );

                        // 10. Conferir estado persistido.

                        const persisted =
                            await readUser(
                                original.employee._id
                            );

                        assert.equal(

                            persisted.mustChangePassword,

                            false
                        );

                        assert.equal(

                            persisted.temporaryPasswordExpiresAt,

                            null
                        );

                        assert.equal(

                            await bcrypt.compare(

                                permanentPassword,

                                persisted.password
                            ),

                            true
                        );

                        // 11. Nova redefinicao revoga
                        // a sessao administrativa anterior.

                        await service.resetTemporaryPassword({

                            actor,

                            userId: original.employee._id,

                            storeId: input.storeId
                        });

                        const revoked =
                            await request({

                                route: "/me",

                                token: regularToken
                            });

                        assert.equal(revoked.status, 403);

                        console.log(
                            "[OK] Primeiro acesso completo validado"
                        );

                        console.log(
                            "[OK] Troca concorrente protegida"
                        );

                        console.log(
                            "[OK] Senha e tokens antigos revogados"
                        );

                    } finally {

                        await new Promise(resolve =>

                            server.close(resolve)
                        );
                    }
                }
            );

            await t.test(

                "Redefinicao de outra unidade bloqueada",


                async () => {

                    await assert.rejects(

                        () => service.resetTemporaryPassword({

                            actor: otherOwner,

                            userId: original.employee._id,

                            storeId: input.storeId
                        }),

                        { code: "EMPLOYEE_PERMISSION_DENIED" }
                    );
                }
            );

            await t.test(

                "Funcionario desativado nao recebe nova credencial",

                async () => {

                    await userModel.updateOne({

                        _id: original.employee._id

                    }, {

                        $set: { active: false },

                        $inc: { authVersion: 1 }
                    });

                    await assert.rejects(

                        () => service.resetTemporaryPassword({

                            actor,

                            userId: original.employee._id,

                            storeId: input.storeId
                        }),

                        { code: "EMPLOYEE_NOT_FOUND" }
                    );
                }
            );

            await t.test(
                "Recuperacao reutiliza troca obrigatoria de senha",
                async () => {

                    guard();

                    const {
                        createEmployeeRecoveryService
                    } = require("../services/auth/employeeRecovery");

                    const permanentPassword =
                        crypto.randomBytes(24).toString("base64url");

                    const employee = await userModel.create({
                        name: "Recuperacao Teste",
                        email: "recuperacao@example.invalid",
                        password: await bcrypt.hash(permanentPassword, 12),
                        role: "employee",
                        store: store._id,
                        active: true,
                        mustChangePassword: false,
                        authVersion: 0
                    });

                    const deliveries = [];

                    const recovery =
                        createEmployeeRecoveryService({
                            userModel,
                            storeModel,

                            beforeSend() {
                                guard();
                            },

                            async sendInvitation(invitation) {
                                guard();
                                deliveries.push(invitation);
                                return true;
                            }
                        });

                    const jwt = require("jsonwebtoken");

                    const oldToken = jwt.verify(
                        issueSession(employee).token,
                        process.env.JWT_SECRET
                    );

                    await recovery.requestRecovery(
                        employee.email
                    );

                    assert.equal(deliveries.length, 1);

                    const code =
                        deliveries[0].temporaryPassword;

                    assert.match(code, /^\d{6}$/);

                    const current = await readUser(
                        employee._id
                    );

                    // Solicitar recuperacao nao bloqueia
                    // a senha ou sessao atual.

                    assert.equal(
                        await bcrypt.compare(
                            permanentPassword,
                            current.password
                        ),
                        true
                    );

                    assert.equal(
                        sessionAllowed(current, oldToken),
                        true
                    );

                    await recovery.requestRecovery(
                        employee.email
                    );

                    assert.equal(deliveries.length, 1);

                    await recovery.requestRecovery(
                        "inexistente@example.invalid"
                    );

                    assert.equal(deliveries.length, 1);

                    const wrongCode =
                        code === "000000"
                            ? "000001"
                            : "000000";

                    await assert.rejects(
                        () => recovery.verifyRecovery(
                            employee.email,
                            wrongCode
                        ),
                        { code: "RECOVERY_CODE_INVALID" }
                    );

                    const result =
                        await recovery.verifyRecovery(
                            employee.email,
                            code
                        );

                    assert.equal(
                        result.mustChangePassword,
                        true
                    );

                    const updated = await readUser(
                        employee._id
                    );

                    assert.equal(
                        updated.mustChangePassword,
                        true
                    );

                    assert.equal(
                        sessionAllowed(updated, oldToken),
                        false
                    );

                    assert.equal(
                        sessionAllowed(
                            updated,
                            jwt.verify(
                                result.token,
                                process.env.JWT_SECRET
                            ),
                            "password_change"
                        ),
                        true
                    );

                    await assert.rejects(
                        () => recovery.verifyRecovery(
                            employee.email,
                            code
                        ),
                        { code: "RECOVERY_CODE_INVALID" }
                    );

                    console.log(
                        "[OK] Recuperacao preserva acesso ate confirmar codigo"
                    );

                    console.log(
                        "[OK] Codigo de seis digitos e uso unico"
                    );

                    console.log(
                        "[OK] Troca obrigatoria reutilizada"
                    );
                }
            );

            await t.test(
                "Recuperacao bloqueia apos cinco tentativas",
                async () => {

                    guard();

                    const {
                        createEmployeeRecoveryService
                    } = require("../services/auth/employeeRecovery");

                    const employee = await userModel.create({
                        name: "Limite de tentativas",
                        email: "limite@example.invalid",
                        password: await bcrypt.hash(
                            crypto.randomBytes(24).toString("hex"),
                            12
                        ),
                        role: "employee",
                        store: store._id,
                        active: true
                    });

                    let code;

                    const recovery =
                        createEmployeeRecoveryService({
                            userModel,
                            storeModel,

                            beforeSend() {
                                guard();
                            },

                            async sendInvitation(invitation) {
                                guard();
                                code = invitation.temporaryPassword;
                                return true;
                            }
                        });

                    await recovery.requestRecovery(employee.email);

                    const wrongCode =
                        code === "000000"
                            ? "000001"
                            : "000000";

                    for (let i = 0; i < 5; i++) {

                        await assert.rejects(
                            () => recovery.verifyRecovery(
                                employee.email,
                                wrongCode
                            ),
                            { code: "RECOVERY_CODE_INVALID" }
                        );
                    }

                    await assert.rejects(
                        () => recovery.verifyRecovery(
                            employee.email,
                            code
                        ),
                        { code: "RECOVERY_CODE_INVALID" }
                    );

                    const current = await readUser(employee._id);

                    assert.equal(current.mustChangePassword, false);
                }
            );

            await t.test(

                "Edicao cadastral preserva identidade e historico",

                async () => {

                    guard();

                    const created = await service.createEmployee({

                        actor,

                        input: {

                            ...input,

                            email: "edicao@example.invalid"
                        }
                    });

                    const id = created.employee._id;

                    const previous = await readUser(id);

                    const renamed = await service.updateEmployee({

                        actor,

                        userId: id,

                        input: {

                            ...input,

                            name: "Nome atualizado",

                            email: previous.email
                        }
                    });

                    assert.equal(renamed.employee._id, id);

                    assert.equal(
                        renamed.employee.name,
                        "Nome atualizado"
                    );

                    assert.equal(renamed.emailChanged, false);

                    assert.equal(renamed.emailSent, null);

                    const current = await readUser(id);

                    assert.equal(
                        current.password,
                        previous.password
                    );

                    assert.equal(
                        current.authVersion,
                        previous.authVersion
                    );

                    const changed = await service.updateEmployee({

                        actor,

                        userId: id,

                        input: {

                            ...input,

                            name: "Nome atualizado",

                            email: "novo-email@example.invalid"
                        }
                    });

                    assert.equal(changed.employee._id, id);

                    assert.equal(changed.emailChanged, true);

                    assert.equal(changed.emailSent, true);

                    const updated = await readUser(id);

                    assert.equal(
                        updated.authVersion,
                        current.authVersion + 1
                    );

                    assert.equal(
                        updated.mustChangePassword,
                        true
                    );

                    assert.equal(
                        updated.email,
                        "novo-email@example.invalid"
                    );

                    assert.match(
                        captured.at(-1).temporaryPassword,
                        /^\d{6}$/
                    );

                    assert.equal(
                        await matchesTemporaryPassword(
                            captured.at(-1).temporaryPassword,
                            updated
                        ),
                        true
                    );

                    await assert.rejects(

                        () => service.updateEmployee({

                            actor: otherOwner,

                            userId: id,

                            input: {

                                ...input,

                                email: updated.email
                            }
                        }),

                        {
                            code: "EMPLOYEE_PERMISSION_DENIED"
                        }
                    );
                }
            );

            await t.test(

                "Recuperacao expirada e concorrente permanece protegida",

                async () => {

                    guard();

                    const {
                        createEmployeeRecoveryService
                    } = require(
                        "../services/auth/employeeRecovery"
                    );

                    const employee = await userModel.create({

                        name: "Recuperacao concorrente",

                        email: "recovery-race@example.invalid",

                        password: await bcrypt.hash(
                            crypto.randomBytes(24).toString("hex"),
                            12
                        ),

                        role: "employee",

                        store: store._id,

                        active: true
                    });

                    const deliveries = [];

                    const recovery =
                        createEmployeeRecoveryService({

                            userModel,

                            storeModel,

                            beforeSend() {
                                guard();
                            },

                            async sendInvitation(invitation) {

                                guard();

                                deliveries.push(invitation);

                                return true;
                            }
                        });

                    await Promise.all([

                        recovery.requestRecovery(employee.email),

                        recovery.requestRecovery(employee.email),

                        recovery.requestRecovery(employee.email)
                    ]);

                    assert.equal(deliveries.length, 1);

                    await userModel.updateOne({

                        _id: employee._id

                    }, {

                        $set: {

                            "passwordRecovery.expiresAt":
                                new Date(Date.now() - 1000),

                            recoveryLastRequestedAt:
                                new Date(Date.now() - 61000)
                        }
                    });

                    await assert.rejects(

                        () => recovery.verifyRecovery(

                            employee.email,

                            deliveries[0].temporaryPassword
                        ),

                        { code: "RECOVERY_CODE_INVALID" }
                    );

                    await recovery.requestRecovery(employee.email);

                    assert.equal(deliveries.length, 2);

                    const code =
                        deliveries[1].temporaryPassword;

                    const results = await Promise.allSettled([

                        recovery.verifyRecovery(
                            employee.email,
                            code
                        ),

                        recovery.verifyRecovery(
                            employee.email,
                            code
                        )
                    ]);

                    assert.equal(

                        results.filter(
                            item => item.status === "fulfilled"
                        ).length,

                        1
                    );

                    assert.equal(

                        results.filter(
                            item => item.status === "rejected"
                        ).length,

                        1
                    );

                    const current = await readUser(employee._id);

                    assert.equal(
                        current.mustChangePassword,
                        true
                    );
                }
            );

            // =====================================
            // LIMITE DE TENTATIVAS VIA HTTP
            // =====================================

            await t.test(

                "Login temporario bloqueia apos cinco tentativas",

                async () => {

                    guard();

                    const created =
                        await service.createEmployee({

                            actor,

                            input: {

                                ...input,

                                email:
                                    "login-limit@example.invalid"
                            }
                        });

                    const code =
                        captured.at(-1).temporaryPassword;

                    assert.match(code, /^\d{6}$/);

                    const wrongCode =
                        code === "000000"
                            ? "000001"
                            : "000000";

                    const express = require("express");

                    const {
                        createManagementAuthentication
                    } = require(
                        "../controllers/managementAuthentication"
                    );

                    const auth =
                        createManagementAuthentication({
                            userModel
                        });

                    const app = express();

                    app.use(express.json());

                    app.post("/signin", auth.login);

                    const server =
                        app.listen(0, "127.0.0.1");

                    try {

                        if (!server.listening) {

                            await new Promise(resolve =>

                                server.once("listening", resolve)
                            );
                        }

                        const url =
                            "http://127.0.0.1:" +
                            server.address().port +
                            "/signin";

                        async function login(password) {

                            return fetch(url, {

                                method: "POST",

                                headers: {

                                    "Content-Type":
                                        "application/json"
                                },

                                body: JSON.stringify({

                                    email:
                                        "login-limit@example.invalid",

                                    password
                                })
                            });
                        }

                        for (let i = 0; i < 5; i++) {

                            const response =
                                await login(wrongCode);

                            assert.equal(
                                response.status,
                                401
                            );

                            await response.text();
                        }

                        // Mesmo o codigo correto deve
                        // permanecer bloqueado.

                        const blocked = await login(code);

                        assert.equal(blocked.status, 401);

                        await blocked.text();

                        const user =
                            await userModel.findById(

                                created.employee._id

                            ).select(
                                "+temporaryPasswordAttempts"
                            );

                        assert.equal(

                            user.temporaryPasswordAttempts,

                            5
                        );

                        // O proprietario pode emitir
                        // uma nova credencial.

                        await service.resetTemporaryPassword({

                            actor,

                            userId: created.employee._id,

                            storeId: input.storeId
                        });

                        const replacement =
                            captured.at(-1).temporaryPassword;

                        const allowed =
                            await login(replacement);

                        assert.equal(allowed.status, 200);

                        const data = await allowed.json();

                        assert.equal(
                            data.mustChangePassword,
                            true
                        );

                        const refreshed =
                            await userModel.findById(

                                created.employee._id

                            ).select(
                                "+temporaryPasswordAttempts"
                            );

                        assert.equal(

                            refreshed.temporaryPasswordAttempts,

                            1
                        );

                    } finally {

                        await new Promise(resolve =>

                            server.close(resolve)
                        );
                    }
                }
            );

            // =====================================
            // LIMITE DE SOLICITACOES DE RECUPERACAO
            // =====================================

            await t.test(

                "Recuperacao respeita tres solicitacoes por hora",

                async () => {

                    guard();

                    const {
                        createEmployeeRecoveryService
                    } = require(
                        "../services/auth/employeeRecovery"
                    );

                    const employee = await userModel.create({

                        name: "Limite de solicitacoes",

                        email: "recovery-limit@example.invalid",

                        password: await bcrypt.hash(

                            crypto.randomBytes(32)
                                .toString("base64url"),

                            12
                        ),

                        role: "employee",

                        store: store._id,

                        active: true
                    });

                    let deliveries = 0;

                    const recovery =
                        createEmployeeRecoveryService({

                            userModel,

                            storeModel,

                            beforeSend() {
                                guard();
                            },

                            async sendInvitation() {

                                guard();

                                deliveries++;

                                return true;
                            }
                        });

                    // Primeira solicitacao.

                    await recovery.requestRecovery(
                        employee.email
                    );

                    assert.equal(deliveries, 1);

                    // Intervalo de 60 segundos.

                    await recovery.requestRecovery(
                        employee.email
                    );

                    assert.equal(deliveries, 1);

                    // Simular passagem do intervalo,
                    // sem alterar a janela de uma hora.

                    async function advanceCooldown() {

                        await userModel.updateOne({

                            _id: employee._id

                        }, {

                            $set: {

                                recoveryLastRequestedAt:
                                    new Date(Date.now() - 61000)
                            }
                        });
                    }

                    await advanceCooldown();

                    await recovery.requestRecovery(
                        employee.email
                    );

                    assert.equal(deliveries, 2);

                    await advanceCooldown();

                    await recovery.requestRecovery(
                        employee.email
                    );

                    assert.equal(deliveries, 3);

                    await advanceCooldown();

                    await recovery.requestRecovery(
                        employee.email
                    );

                    assert.equal(deliveries, 3);

                    // Simular encerramento da janela.

                    await userModel.updateOne({

                        _id: employee._id

                    }, {

                        $set: {

                            recoveryWindowStartedAt:
                                new Date(Date.now() - 3601000),

                            recoveryLastRequestedAt:
                                new Date(Date.now() - 61000)
                        }
                    });

                    await recovery.requestRecovery(
                        employee.email
                    );

                    assert.equal(deliveries, 4);

                    const current =
                        await userModel.findById(

                            employee._id

                        ).select(
                            "+recoveryRequestCount"
                        );

                    assert.equal(

                        current.recoveryRequestCount,

                        1
                    );
                }
            );

            // =====================================
            // RECUPERACAO COMPLETA VIA HTTP
            // =====================================

            await t.test(

                "Codigo recuperado nao pode ser reutilizado no login",

                async () => {

                    guard();

                    const {
                        createEmployeeRecoveryService
                    } = require(
                        "../services/auth/employeeRecovery"
                    );

                    const {
                        createManagementAuthentication
                    } = require(
                        "../controllers/managementAuthentication"
                    );

                    const {
                        createManagementAuth
                    } = require("../middlewares/auth");

                    const previousPassword =
                        crypto.randomBytes(24)
                            .toString("base64url");

                    const newPassword =
                        crypto.randomBytes(24)
                            .toString("base64url");

                    const employee = await userModel.create({

                        name: "Recuperacao completa",

                        email:
                            "recovery-complete@example.invalid",

                        password: await bcrypt.hash(

                            previousPassword,

                            12
                        ),

                        role: "employee",

                        store: store._id,

                        active: true
                    });

                    let code;

                    const recovery =
                        createEmployeeRecoveryService({

                            userModel,

                            storeModel,

                            beforeSend() {
                                guard();
                            },

                            async sendInvitation(invitation) {

                                guard();

                                code =
                                    invitation.temporaryPassword;

                                return true;
                            }
                        });

                    await recovery.requestRecovery(
                        employee.email
                    );

                    const challenge =
                        await recovery.verifyRecovery(

                            employee.email,

                            code
                        );

                    assert.equal(

                        challenge.mustChangePassword,

                        true
                    );

                    const express = require("express");

                    const auth =
                        createManagementAuthentication({

                            userModel
                        });

                    const app = express();

                    app.use(express.json());

                    app.post("/signin", auth.login);

                    app.post(

                        "/change-password",

                        createManagementAuth({

                            userModel,

                            purpose: "password_change"
                        }),

                        auth.changeTemporaryPassword
                    );

                    app.get(

                        "/me",

                        createManagementAuth({

                            userModel
                        }),

                        auth.getCurrentUser
                    );

                    const server =
                        app.listen(0, "127.0.0.1");

                    try {

                        if (!server.listening) {

                            await new Promise(resolve =>

                                server.once("listening", resolve)
                            );
                        }

                        const base =
                            "http://127.0.0.1:" +
                            server.address().port;

                        async function post(route, body, token) {

                            const response = await fetch(

                                base + route,

                                {

                                    method: "POST",

                                    headers: {

                                        "Content-Type":
                                            "application/json",

                                        ...(token

                                            ? {

                                                Authorization:
                                                    "Bearer " + token
                                            }

                                            : {})
                                    },

                                    body: JSON.stringify(body)
                                }
                            );

                            return {

                                status: response.status,

                                data: await response.json()
                            };
                        }

                        const reused =
                            await post("/signin", {

                                email: employee.email,

                                password: code
                            });

                        assert.equal(reused.status, 401);

                        const previous =
                            await post("/signin", {

                                email: employee.email,

                                password: previousPassword
                            });

                        assert.equal(previous.status, 401);

                        const changed = await post(

                            "/change-password",

                            { newPassword },

                            challenge.token
                        );

                        assert.equal(changed.status, 200);

                        assert.equal(

                            changed.data.mustChangePassword,

                            false
                        );

                        const current = await fetch(

                            base + "/me",

                            {

                                headers: {

                                    Authorization:
                                        "Bearer " +
                                        changed.data.token
                                }
                            }
                        );

                        assert.equal(current.status, 200);

                        await current.json();

                        const regular =
                            await post("/signin", {

                                email: employee.email,

                                password: newPassword
                            });

                        assert.equal(regular.status, 200);

                        assert.equal(

                            regular.data.mustChangePassword,

                            false
                        );

                        const persisted =
                            await readUser(employee._id);

                        assert.equal(

                            persisted.mustChangePassword,

                            false
                        );

                        assert.equal(

                            persisted.temporaryPasswordFormat,

                            "legacy"
                        );

                        assert.equal(

                            await bcrypt.compare(

                                newPassword,

                                persisted.password
                            ),

                            true
                        );

                        console.log(

                            "[OK] Recuperacao concluida com nova senha definitiva"
                        );

                    } finally {

                        await new Promise(resolve =>

                            server.close(resolve)
                        );
                    }
                }
            );

            await t.test(

                "Servico padrao nao cadastra com e-mail desabilitado",

                async () => {

                    const disabled =
                        createEmployeeInvitationService({

                            userModel,

                            storeModel
                        });

                    const count =
                        await userModel.countDocuments();

                    await assert.rejects(

                        () => disabled.createEmployee({

                            actor,

                            input: {

                                ...input,

                                email: "bloqueado@example.invalid"
                            }
                        }),

                        { code: "EMPLOYEE_EMAIL_DISABLED" }
                    );

                    assert.equal(

                        await userModel.countDocuments(),

                        count
                    );
                }
            );

        } finally {

            // Remover referencias as senhas
            // ficticias capturadas pelos testes.

            try {

                if (cleanupAllowed) {

                    guard();

                    for (const name of names) {

                        assert.match(

                            name,

                            /^employee_invitation_(user|store)_test_[a-f0-9]{24}$/
                        );

                        const found =
                            await connection.db.listCollections({

                                name

                            }).toArray();

                        if (found.length === 1) {

                            await connection.db.collection(name)

                                .drop();
                        }
                    }

                    console.log(

                        "[OK] Colecoes temporarias removidas"
                    );
                }

            } finally {

                await mongoose.disconnect();
            }
        }
    }
);

"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const http = require("node:http");

require("dotenv").config({ quiet: true });

const mongoose = require("mongoose");
const express = require("express");
const bcrypt = require("bcryptjs");

const DATABASE = "eskimo_approval_test";

const URI =
    "mongodb://127.0.0.1:27017/eskimo_approval_test";

assert.equal(
    process.env.NODE_ENV,
    "development"
);

assert.equal(
    process.env.APPROVAL_DATABASE,
    DATABASE
);

assert.equal(
    process.env.MONGODB_URI,
    URI
);

for (const name of [

    "JWT_SECRET",

    "CUSTOMER_JWT_SECRET",

    "CUSTOMER_LOGIN_CODE_SECRET",

    "CUSTOMER_PASSWORD_RESET_SECRET",

    "CUSTOMER_REGISTRATION_CODE_SECRET"

]) {

    process.env[name] =
        crypto.randomBytes(48).toString("hex");
}

// Impedir qualquer envio de email real.

const resendModule = require.resolve("../utils/resend");

require.cache[resendModule] = {

    id: resendModule,

    filename: resendModule,

    loaded: true,

    exports: {
        emails: {
            async send() {

                throw new Error(
                    "Envio externo proibido neste teste."
                );
            }
        }
    }
};

const Client = require("../models/clients");

const CustomerSession =
    require("../models/customerSession");

const clientsRouter =
    require("../routes/clients");

const {
    MAX_ADDRESSES
} = require("../utils/customerAccountValidation");

const suffix = crypto.randomBytes(8).toString("hex");

const fixtureName =
    "Customer Account Approval " + suffix;

const emails = [

    "account-a-" + suffix + "@example.test",

    "account-b-" + suffix + "@example.test"
];

const password =
    "Approval-" + crypto.randomBytes(16).toString("hex");

let server;
let baseUrl;
let cleanupAuthorized = false;
let checks = 0;

function success(message) {

    checks++;

    console.log("[OK]", message);
}

function guardDatabase() {

    assert.equal(
        mongoose.connection.readyState,
        1
    );

    assert.equal(
        mongoose.connection.name,
        DATABASE
    );

    assert.equal(
        mongoose.connection.host,
        "127.0.0.1"
    );

    assert.equal(
        process.env.MONGODB_URI,
        URI
    );
}

const address = {

    label: "Casa",

    street: "Rua de Teste",

    number: "100",

    complement: "",

    neighborhood: "Campinho",

    city: "Rio de Janeiro",

    state: "RJ",

    zipCode: "21330000",

    reference: ""
};

async function startServer() {

    const app = express();

    app.use(express.json({
        limit: "32kb"
    }));

    app.use((req, res, next) => {

        guardDatabase();

        const route =
            req.method + " " + req.path;

        const allowed =

            route === "POST /clients/login/password" ||

            route === "GET /clients/me" ||

            route === "PATCH /clients/me" ||

            route === "POST /clients/me/addresses" ||

            /^(PATCH|DELETE) \/clients\/me\/addresses\/[^/]+$/.test(
                route
            );

        if (!allowed) {

            return res.status(403).send({
                message: "Rota proibida."
            });
        }

        if (
            route === "POST /clients/login/password" &&
            !emails.includes(req.body?.email)
        ) {

            return res.status(403).send({
                message: "Cliente fora das fixtures."
            });
        }

        return next();
    });

    app.use("/clients", clientsRouter);

    app.use((error, req, res, next) => {

        console.error(
            "[ERRO HTTP]",
            error.name
        );

        return res.status(
            error.status === 400 ? 400 : 500
        ).send({
            message: "Erro no ambiente de aprovacao."
        });
    });

    server = http.createServer(app);

    await new Promise((resolve, reject) => {

        server.once("error", reject);

        server.listen(
            0,
            "127.0.0.1",
            resolve
        );
    });

    baseUrl =
        "http://127.0.0.1:" +
        server.address().port;
}

async function request(method, route, token, body) {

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

        baseUrl + route,

        {
            method,
            headers,
            ...(body === undefined
                ? {}
                : { body: JSON.stringify(body) }),
            redirect: "error",
            signal: AbortSignal.timeout(15000)
        }
    );

    return {
        status: response.status,
        headers: response.headers,
        data: await response.json().catch(() => null)
    };
}

function expect(result, status, label) {

    assert.equal(
        result.status,
        status,
        label
    );

    return result.data;
}

async function login(email) {

    const result = await request(

        "POST",

        "/clients/login/password",

        null,

        {
            email,
            password
        }
    );

    const data = expect(
        result,
        200,
        "Login"
    );

    assert.equal(
        typeof data.token,
        "string"
    );

    return data.token;
}

async function readCustomer(id) {

    guardDatabase();

    return Client.findById(id)
        .select("+password")
        .lean();
}

async function main() {

    try {

        await mongoose.connect(URI, {
            dbName: DATABASE,
            serverSelectionTimeoutMS: 5000
        });

        guardDatabase();

        assert.equal(

            await Client.countDocuments({
                email: { $in: emails }
            }),

            0
        );

        cleanupAuthorized = true;

        await Client.createIndexes();

        await CustomerSession.createIndexes();

        const hash = await bcrypt.hash(
            password,
            10
        );

        const customerA = await Client.create({

            name: fixtureName,

            email: emails[0],

            phone: "21999999999",

            password: hash,

            emailVerifiedAt: new Date()
        });

        const customerB = await Client.create({

            name: fixtureName,

            email: emails[1],

            phone: "21999999998",

            password: hash,

            emailVerifiedAt: new Date()
        });

        await startServer();

        const tokenA = await login(emails[0]);

        const tokenB = await login(emails[1]);

        success("Dois clientes independentes autenticados");

        // =================================
        // AUTENTICACAO OBRIGATORIA
        // =================================

        const anonymousRoutes = [

            ["GET", "/clients/me"],

            ["PATCH", "/clients/me"],

            ["POST", "/clients/me/addresses"],

            [
                "PATCH",
                "/clients/me/addresses/507f1f77bcf86cd799439011"
            ],

            [
                "DELETE",
                "/clients/me/addresses/507f1f77bcf86cd799439011"
            ]
        ];

        for (const [method, route] of anonymousRoutes) {

            expect(

                await request(
                    method,
                    route
                ),

                401,

                "Acesso sem sessao"
            );
        }

        success("Todas as rotas da conta exigem autenticacao");

        // =================================
        // ISOLAMENTO DO PERFIL
        // =================================

        const originalA =
            await readCustomer(customerA._id);

        const originalB =
            await readCustomer(customerB._id);

        const me = await request(

            "GET",

            "/clients/me",

            tokenA
        );

        expect(me, 200, "Perfil proprio");

        assert.equal(
            me.data.email,
            emails[0]
        );

        assert.equal(
            me.data.password,
            undefined
        );

        assert.ok(
            me.headers
                .get("cache-control")
                ?.includes("no-store")
        );

        success("Perfil privado sem exposicao de senha");

        expect(

            await request(

                "PATCH",

                "/clients/me",

                tokenA,

                {
                    name: "Cliente A Atualizado",
                    phone: "(21) 98888-8888"
                }
            ),

            200,

            "Alteracao de perfil"
        );

        const updatedA =
            await readCustomer(customerA._id);

        assert.equal(
            updatedA.name,
            "Cliente A Atualizado"
        );

        assert.equal(
            updatedA.phone,
            "21988888888"
        );

        assert.equal(
            updatedA.email,
            originalA.email
        );

        assert.equal(
            updatedA.password,
            originalA.password
        );

        assert.equal(
            updatedA.emailVerifiedAt.getTime(),
            originalA.emailVerifiedAt.getTime()
        );

        success("Nome e telefone alterados com seguranca");

        for (const field of [

            "email",

            "password",

            "passwordVersion",

            "emailVerifiedAt",

            "active",

            "role",

            "_id",

            "addresses",

            "clientId",

            "$set"

        ]) {

            expect(

                await request(

                    "PATCH",

                    "/clients/me",

                    tokenA,

                    {
                        name: "Alteracao proibida",
                        phone: "21999999999",
                        [field]: "teste"
                    }
                ),

                400,

                "Campo protegido: " + field
            );
        }

        success("Campos protegidos rejeitados pela API real");

        const protectedA =
            await readCustomer(customerA._id);

        assert.deepEqual(
            protectedA,
            updatedA
        );

        const unchangedB =
            await readCustomer(customerB._id);

        assert.deepEqual(
            unchangedB,
            originalB
        );

        success("Tentativas invalidas nao modificaram nenhuma conta");

        // =================================
        // ENDERECOS INDEPENDENTES
        // =================================

        const addressA = expect(

            await request(

                "POST",

                "/clients/me/addresses",

                tokenA,

                address
            ),

            201,

            "Endereco do cliente A"
        );

        const addressB = expect(

            await request(

                "POST",

                "/clients/me/addresses",

                tokenB,

                {
                    ...address,
                    number: "200"
                }
            ),

            201,

            "Endereco do cliente B"
        );

        const idA =
            addressA.addresses[0]._id;

        const idB =
            addressB.addresses[0]._id;

        assert.notEqual(idA, idB);

        success("Enderecos vinculados aos respectivos clientes");

        const meA = expect(

            await request(
                "GET",
                "/clients/me",
                tokenA
            ),

            200,

            "Consulta dos enderecos"
        );

        assert.equal(
            meA.addresses.length,
            1
        );

        assert.equal(
            meA.addresses[0]._id,
            idA
        );

        success("Cliente nao recebe enderecos de terceiros");

        expect(

            await request(

                "PATCH",

                "/clients/me/addresses/" + idB,

                tokenA,

                {
                    ...address,
                    number: "999"
                }
            ),

            404,

            "Edicao de endereco alheio"
        );

        success("Edicao de endereco alheio bloqueada");

        expect(

            await request(

                "DELETE",

                "/clients/me/addresses/" + idB,

                tokenA
            ),

            404,

            "Exclusao de endereco alheio"
        );

        success("Exclusao de endereco alheio bloqueada");

        const savedB =
            await readCustomer(customerB._id);

        assert.equal(
            savedB.addresses.length,
            1
        );

        assert.equal(
            savedB.addresses[0].number,
            "200"
        );

        success("Endereco da outra conta permaneceu intacto");

        expect(

            await request(

                "PATCH",

                "/clients/me/addresses/invalid-id",

                tokenA,

                address
            ),

            400,

            "Identificador invalido"
        );

        expect(

            await request(

                "DELETE",

                "/clients/me/addresses/invalid-id",

                tokenA
            ),

            400,

            "Identificador invalido na exclusao"
        );

        success("Identificadores invalidos rejeitados");

        for (const invalid of [

            { ...address, state: "XX" },

            { ...address, zipCode: "123" },

            { ...address, street: "A".repeat(161) },

            { ...address, _id: idB },

            { ...address, clientId: String(customerB._id) }

        ]) {

            expect(

                await request(

                    "POST",

                    "/clients/me/addresses",

                    tokenA,

                    invalid
                ),

                400,

                "Endereco invalido"
            );
        }

        success("Validacao real dos campos de endereco aprovada");

        expect(

            await request(

                "PATCH",

                "/clients/me/addresses/" + idA,

                tokenA,

                {
                    ...address,
                    number: "101"
                }
            ),

            200,

            "Edicao de endereco proprio"
        );

        const edited =
            await readCustomer(customerA._id);

        assert.equal(
            edited.addresses[0].number,
            "101"
        );

        success("Edicao de endereco proprio preservada");

        expect(

            await request(

                "DELETE",

                "/clients/me/addresses/" + idA,

                tokenA
            ),

            200,

            "Exclusao de endereco proprio"
        );

        const deleted =
            await readCustomer(customerA._id);

        assert.equal(
            deleted.addresses.length,
            0
        );

        success("Exclusao de endereco proprio preservada");

        // =================================
        // LIMITE ATOMICO DE ENDERECOS
        // =================================

        guardDatabase();

        await Client.updateOne(

            {
                _id: customerA._id,
                email: emails[0]
            },

            {
                $set: {
                    addresses: Array.from(

                        { length: MAX_ADDRESSES - 1 },

                        (_, index) => ({
                            ...address,
                            number: String(index + 1)
                        })
                    )
                }
            }
        );

        const concurrent = await Promise.all([

            request(

                "POST",

                "/clients/me/addresses",

                tokenA,

                address
            ),

            request(

                "POST",

                "/clients/me/addresses",

                tokenA,

                address
            )
        ]);

        assert.equal(

            concurrent.filter(
                item => item.status === 201
            ).length,

            1
        );

        assert.equal(

            concurrent.filter(
                item => item.status === 409
            ).length,

            1
        );

        const limited =
            await readCustomer(customerA._id);

        assert.equal(

            limited.addresses.length,

            MAX_ADDRESSES
        );

        success("Limite atomico respeitado em requisicoes simultaneas");

        expect(

            await request(

                "POST",

                "/clients/me/addresses",

                tokenA,

                address
            ),

            409,

            "Limite de enderecos"
        );

        success("Limite de enderecos confirmado");

        // =================================
        // CONTA DESATIVADA
        // =================================

        guardDatabase();

        await Client.updateOne(

            {
                _id: customerB._id,
                email: emails[1]
            },

            {
                $set: {
                    active: false
                }
            }
        );

        expect(

            await request(

                "PATCH",

                "/clients/me",

                tokenB,

                {
                    name: "Cliente desativado",
                    phone: "21999999999"
                }
            ),

            403,

            "Conta desativada"
        );

        success("Conta desativada nao pode editar perfil");

    } finally {

        try {

            if (server) {

                server.closeAllConnections();

                await new Promise(
                    resolve => server.close(resolve)
                );
            }

            if (cleanupAuthorized) {

                guardDatabase();

                const clients = await Client.find({

                    email: { $in: emails }

                }).select("_id email");

                const ids = clients.map(
                    item => item._id
                );

                await CustomerSession.deleteMany({

                    customer: { $in: ids }
                });

                await Client.deleteMany({

                    _id: { $in: ids },

                    email: { $in: emails }
                });

                assert.equal(

                    await Client.countDocuments({

                        email: { $in: emails }
                    }),

                    0
                );

                assert.equal(

                    await CustomerSession.countDocuments({

                        customer: { $in: ids }
                    }),

                    0
                );

                success("Fixtures e sessoes de teste removidas");
            }

        } finally {

            await mongoose.disconnect();
        }
    }

    console.log("\n=====================================");
    console.log("AUTH.5D.3B - CONTA PROTEGIDA");
    console.log("=====================================");
    console.log("Validacoes integradas:", checks);
    console.log("Perfil: APROVADO");
    console.log("Campos internos: PROTEGIDOS");
    console.log("Enderecos: APROVADOS");
    console.log("Isolamento entre clientes: APROVADO");
    console.log("Concorrencia: APROVADA");
    console.log("MongoDB de producao: NAO ACESSADO");
    console.log("Emails reais: NAO ENVIADOS");
}

main().catch(error => {

    console.error(
        "[ERRO] Integracao da conta nao aprovada."
    );

    console.error(
        error.name,
        error instanceof assert.AssertionError
            ? error.message.split("\n")[0]
            : ""
    );

    console.error(
        "Identificador dos testes:",
        suffix
    );

    process.exitCode = 1;
});

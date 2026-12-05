
require("dotenv").config({ quiet: true });

const mongoose = require("mongoose");

mongoose.set("autoIndex", false);
mongoose.set("autoCreate", false);

const Store = require("../models/stores");
const User = require("../models/users");
const Client = require("../models/clients");
const Product = require("../models/products");
const StoreProduct = require("../models/storeProducts");

const TEST_DATABASE = "eskimo";

let failures = 0;
let warnings = 0;

// =====================================
// RESULTADOS
// =====================================

function success(message) {
    console.log(`[OK] ${message}`);
}

function fail(message) {
    failures++;
    console.log(`[ERRO] ${message}`);
}

function warn(message) {
    warnings++;
    console.log(`[AVISO] ${message}`);
}

function check(condition, message) {
    if (condition) {
        success(message);
        return true;
    }

    fail(message);
    return false;
}

function hasVariable(name) {
    return Boolean(
        process.env[name]?.trim()
    );
}

// =====================================
// VERIFICAR VARIÁVEIS
// =====================================

function checkEnvironment() {
    console.log("\n=== VARIÁVEIS DE AMBIENTE ===\n");

    const requiredVariables = [
        "MONGODB_URI",
        "JWT_SECRET",
        "FRONTEND_URL",
        "ADMIN_URL",

        "PIX_REQUEST_HASH_SECRET",

        "MP_TEST_ACCESS_TOKEN",
        "MP_TEST_COLLECTOR_ID",
        "MP_TEST_STORE_ID",
        "MP_TEST_BUYER_CLIENT_ID",
        "MP_TEST_MERCHANT_ACCOUNT",
        "MP_TEST_WEBHOOK_SECRET",

        "UBER_CLIENT_ID",
        "UBER_CLIENT_SECRET",
        "UBER_CUSTOMER_ID",
        "UBER_TEST_CUSTOMER_ID",
        "UBER_PICKUP_PHONE"
    ];

    for (const name of requiredVariables) {
        check(
            hasVariable(name),
            `${name} configurada`
        );
    }

    check(
        process.env.PAYMENTS_V2_ENABLED === "false",
        "Pagamentos V2 desativados durante a verificação"
    );

    check(
        process.env.UBER_DELIVERY_TEST_ENABLED === "false",
        "Contratação de entregas desativada"
    );

    check(
        process.env.UBER_ENV === "sandbox",
        "UBER_ENV configurado como sandbox"
    );

    check(
        /^[a-f0-9]{64}$/i.test(
            process.env.PIX_REQUEST_HASH_SECRET || ""
        ),
        "Chave de hash possui formato válido"
    );

    check(
        /^\d+$/.test(
            process.env.MP_TEST_COLLECTOR_ID || ""
        ),
        "Collector ID possui formato numérico"
    );

    check(
        mongoose.isValidObjectId(
            process.env.MP_TEST_STORE_ID
        ),
        "Identificador da loja válido"
    );

    check(
        mongoose.isValidObjectId(
            process.env.MP_TEST_BUYER_CLIENT_ID
        ),
        "Identificador do cliente válido"
    );

    check(
        hasVariable("UBER_TEST_CUSTOMER_ID") &&
        process.env.UBER_TEST_CUSTOMER_ID ===
            process.env.UBER_CUSTOMER_ID,

        "Customer IDs da Uber coincidem"
    );

    const phone = String(
        process.env.UBER_PICKUP_PHONE || ""
    ).replace(/\D/g, "");

    check(
        /^(?:55)?\d{10,11}$/.test(phone),
        "Telefone de coleta possui formato válido"
    );

    warn(
        "A validade e o ambiente das credenciais externas " +
        "devem ser confirmados nos respectivos painéis."
    );
}

// =====================================
// VERIFICAR BANCO DE DADOS
// =====================================

async function checkDatabase() {
    console.log("\n=== MONGODB ===\n");

    await mongoose.connect(
        process.env.MONGODB_URI,
        {
            autoIndex: false,
            autoCreate: false,
            serverSelectionTimeoutMS: 10000
        }
    );

    success("Conexão com MongoDB estabelecida");

    const databaseName =
        mongoose.connection.db.databaseName;

    console.log(
        "Banco conectado:",
        databaseName
    );

    const correctDatabase = check(
        databaseName === TEST_DATABASE,
        `Banco de dados autorizado: ${TEST_DATABASE}`
    );

    if (!correctDatabase) {
        return false;
    }

    warn(
        "Utilizando o banco atual da Eskimó para testes. " +
        "Faça um backup antes de iniciar operações."
    );

    // =====================================
    // VERIFICAR SUPORTE A TRANSAÇÕES
    // =====================================

    const hello =
        await mongoose.connection.db.command({
            hello: 1
        });

    const supportsTransactions =
        Boolean(hello.setName) ||
        hello.msg === "isdbgrid";

    if (
        !check(
            supportsTransactions,
            "MongoDB suporta transações"
        )
    ) {
        return false;
    }

    const session =
        await mongoose.startSession();

    try {
        // Transação somente de leitura.

        await session.withTransaction(async () => {
            await Store.findOne({})
                .select("_id")
                .session(session)
                .lean();
        });

        success("Transação de leitura executada");

    } catch {
        fail("Não foi possível executar uma transação");

        return false;

    } finally {
        await session.endSession();
    }

    return true;
}

// =====================================
// VERIFICAR LOJA
// =====================================

async function checkStore() {
    console.log("\n=== LOJA DE TESTE ===\n");

    const store = await Store.findOne({
        _id: process.env.MP_TEST_STORE_ID,
        active: true
    });

    if (
        !check(
            Boolean(store),
            "Loja de teste encontrada e ativa"
        )
    ) {
        return null;
    }

    console.log(
        "Loja:",
        store.name
    );

    const address = store.address || {};

    const requiredFields = [
        "street",
        "number",
        "city",
        "state",
        "zipCode"
    ];

    check(
        requiredFields.every(field =>
            Boolean(
                String(address[field] || "").trim()
            )
        ),
        "Endereço de coleta completo"
    );

    check(
        store.onlineOrderSettings
            ?.paymentMethods
            ?.pix
            ?.enabled === true,

        "Pix habilitado nas configurações da loja"
    );

    const serviceFee =
        store.onlineOrderSettings?.serviceFee;

    if (serviceFee?.enabled) {
        success(
            "Taxa de serviço habilitada"
        );
    } else {
        warn(
            "Taxa de serviço desativada"
        );
    }

    // =====================================
    // VERIFICAR PROPRIETÁRIO
    // =====================================

    const owner = await User.exists({
        _id: {
            $in: store.owners || []
        },
        role: "owner",
        active: true
    });

    check(
        Boolean(owner),
        "Loja possui proprietário ativo"
    );

    return store;
}

// =====================================
// VERIFICAR CLIENTE DE TESTE
// =====================================

async function checkClient() {
    console.log("\n=== CLIENTE DE TESTE ===\n");

    const client = await Client.findOne({
        _id: process.env.MP_TEST_BUYER_CLIENT_ID,
        active: true
    });

    if (
        !check(
            Boolean(client),
            "Cliente autorizado encontrado"
        )
    ) {
        return;
    }

    check(
        Boolean(client.email?.includes("@")),
        "Cliente possui e-mail"
    );

    check(
        Boolean(client.phone),
        "Cliente possui telefone"
    );

    check(
        Array.isArray(client.addresses) &&
        client.addresses.length > 0,

        "Cliente possui endereço cadastrado"
    );

    const requiredFields = [
        "street",
        "number",
        "neighborhood",
        "city",
        "state",
        "zipCode"
    ];

    const validAddress =
        (client.addresses || []).some(address =>
            requiredFields.every(field =>
                Boolean(
                    String(address[field] || "").trim()
                )
            )
        );

    check(
        validAddress,
        "Cliente possui endereço completo"
    );
}

// =====================================
// VERIFICAR CATÁLOGO E ESTOQUE
// =====================================

async function checkStock(storeId) {
    console.log("\n=== PRODUTOS E ESTOQUE ===\n");

    const storeProducts = await StoreProduct.find({
        store: storeId,

        available: true,

        availableOnline: true
    })
        .populate("product")
        .lean();

    const availableProducts =
        storeProducts.filter(item => {
            const stock = item.stock;

            const reserved =
                item.reservedStock ?? 0;

            return (
                item.product &&
                item.product.available !== false &&
                Number.isSafeInteger(stock) &&
                Number.isSafeInteger(reserved) &&
                reserved >= 0 &&
                stock - reserved > 0 &&
                Number.isFinite(item.price) &&
                item.price > 0
            );
        });

    check(
        availableProducts.length > 0,

        "Loja possui produtos disponíveis para compra"
    );

    console.log(
        "Produtos disponíveis:",
        availableProducts.length
    );

    const inconsistentStock =
        await StoreProduct.countDocuments({
            store: storeId,

            $expr: {
                $or: [
                    {
                        $lt: [
                            {
                                $ifNull: [
                                    "$reservedStock",
                                    0
                                ]
                            },
                            0
                        ]
                    },
                    {
                        $gt: [
                            {
                                $ifNull: [
                                    "$reservedStock",
                                    0
                                ]
                            },
                            "$stock"
                        ]
                    },
                    {
                        $lt: [
                            "$stock",
                            0
                        ]
                    }
                ]
            }
        });

    check(
        inconsistentStock === 0,
        "Não existem estoques negativos ou reservas superiores ao estoque"
    );
}

// =====================================
// EXECUTAR VERIFICAÇÃO
// =====================================

async function main() {
    console.log(
        "\nESKIMÓ - VERIFICAÇÃO DO AMBIENTE DE TESTE"
    );

    try {
        checkEnvironment();

        if (failures > 0) {
            return;
        }

        const databaseReady =
            await checkDatabase();

        if (!databaseReady) {
            return;
        }

        const store =
            await checkStore();

        await checkClient();

        if (store) {
            await checkStock(store._id);
        }

    } catch (error) {
        fail(
            `Falha durante a verificação (${error.name})`
        );

    } finally {
        await mongoose.disconnect();

        console.log("\n=== RESULTADO FINAL ===\n");

        console.log("Erros:", failures);
        console.log("Avisos:", warnings);

        if (failures > 0) {
            console.log(
                "\nAmbiente não está pronto para testes."
            );

            process.exitCode = 1;

        } else {
            console.log(
                "\nVerificações locais concluídas."
            );

            console.log(
                "Confirme as credenciais externas " +
                "antes de habilitar as integrações."
            );
        }
    }
}

main().catch(() => {
    process.exitCode = 1;
});

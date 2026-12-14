
const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");

require("dotenv").config();

const { validateStartup } = require("./config/environment");

const runtimeConfig = validateStartup(
    process.env,
    mongoose.mongo.MongoClient
);

// =====================================
// MIDDLEWARES E SERVIÇOS
// =====================================

const installPerformanceMonitor = require(
    "./middlewares/performanceMonitor"
);

const attachManagementRealtime = require(
    "./realtime/managementRealtime"
);

// =====================================
// ROTAS
// =====================================

const productsRouter = require("./routes/products");
const categoriesRouter = require("./routes/categories");
const ordersRouter = require("./routes/orders");
const usersRouter = require("./routes/users");
const clientsRouter = require("./routes/clients");
const storesRouter = require("./routes/stores");

const storeProductsRouter = require(
    "./routes/storeProducts"
);

const promotionsRouter = require("./routes/promotions");
const cartRouter = require("./routes/cart");

const factoryTemplatesRouter = require("./routes/factoryTemplates");

const factoryProductMappingsRouter = require("./routes/factoryProductMappings");

const factoryOrdersRouter = require("./routes/factoryOrders");

const suppliersRouter = require(
    "./routes/suppliers"
);

const stockMovementRouter = require(
    "./routes/stockMovements"
);

const cashSessionsRouter = require(
    "./routes/cash/cashSessions"
);

const cashRegistersRouter = require(
    "./routes/cash/cashRegisters"
);

const deliveryRouter = require("./routes/delivery");
const pixCheckoutRouter = require("./routes/pixCheckout");

const mercadoPagoWebhookRouter = require(
    "./routes/mercadoPagoWebhook"
);

const paymentTerminalsRouter = require(
    "./routes/paymentTerminals"
);

const checkoutV2Router = require(
    "./routes/checkoutV2"
);

const pdvSalesRouter = require(
    "./routes/pdvSales"
);

// =====================================
// INICIALIZAR EXPRESS
// =====================================

const app = express();

app.disable("x-powered-by");

// =====================================
// MIDDLEWARES
// =====================================

installPerformanceMonitor(app);

app.use(
    cors({
        origin: runtimeConfig.allowedOrigins
    })
);

app.use(express.json());

// =====================================
// MONGODB
// =====================================

// A conexao sera iniciada antes do servidor HTTP.

// =====================================
// ENDPOINT INICIAL
// =====================================

app.get("/", (req, res) => {
    res.send({
        message: "API do catálogo funcionando"
    });
});

// =====================================
// REGISTRAR ROTAS
// =====================================

app.use("/products", productsRouter);
app.use("/categories", categoriesRouter);
app.use("/orders", ordersRouter);
app.use("/users", usersRouter);
app.use("/clients", clientsRouter);
app.use("/stores", storesRouter);

app.use("/store-products", storeProductsRouter);
app.use("/promotions", promotionsRouter);
app.use("/cart", cartRouter);
app.use("/stock-movements", stockMovementRouter);
app.use("/suppliers", suppliersRouter);
app.use("/factory-templates", factoryTemplatesRouter);
app.use("/factory-product-mappings", factoryProductMappingsRouter);
app.use("/factory-orders", factoryOrdersRouter);

app.use("/cash", cashSessionsRouter);
app.use("/cash/registers", cashRegistersRouter);

app.use("/delivery", deliveryRouter);
app.use("/checkout/pix", pixCheckoutRouter);
app.use("/webhooks/mercadopago", mercadoPagoWebhookRouter);

app.use("/payment-terminals", paymentTerminalsRouter);
app.use("/checkout/v2", checkoutV2Router);

app.use("/pdv/sales", pdvSalesRouter);

// =====================================
// ROTA NÃO ENCONTRADA
// =====================================

app.use((req, res) => {
    res.status(404).send({
        message: "Rota não encontrada"
    });
});

// =====================================
// TRATAMENTO DE ERROS
// =====================================

app.use(require("./middlewares/apiErrorHandler"));

// =====================================
// INICIAR SERVIDOR
// =====================================

async function startServer() {

    await mongoose.connect(process.env.MONGODB_URI);

    console.log("MongoDB conectado");

    const localLalamoveApproval =

        process.env.LALAMOVE_CHECKOUT_PAYMENT_ENABLED === "true" ||

        process.env.LALAMOVE_SANDBOX_DISPATCH_ENABLED === "true";

    const httpServer = app.listen(

        runtimeConfig.port,

        ...(localLalamoveApproval

            ? ["127.0.0.1"]

            : []),

        () => {
        console.log("Servidor rodando na porta " + runtimeConfig.port);
    });

    attachManagementRealtime(httpServer);
}

startServer().catch(async error => {
    console.error("Falha ao iniciar o servidor:", error.name);
    await mongoose.disconnect().catch(() => {});
    process.exitCode = 1;
});

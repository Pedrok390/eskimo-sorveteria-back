
const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");

require("dotenv").config();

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

// =====================================
// MIDDLEWARES
// =====================================

installPerformanceMonitor(app);

app.use(
    cors({
        origin: [
            "http://localhost:5173",
            "http://localhost:5174",
            process.env.FRONTEND_URL,
            process.env.ADMIN_URL
        ].filter(Boolean)
    })
);

app.use(express.json());

// =====================================
// MONGODB
// =====================================

mongoose
    .connect(process.env.MONGODB_URI)
    .then(() => {
        console.log("MongoDB conectado");
    })
    .catch(error => {
        console.error(
            "Erro ao conectar ao MongoDB:",
            error
        );
    });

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

app.use((err, req, res, next) => {
    console.error(err);

    res.status(err.statusCode || 500).send({
        message:
            err.message ||
            "Erro interno do servidor"
    });
});

// =====================================
// INICIAR SERVIDOR
// =====================================

const PORT = process.env.PORT || 3000;

const httpServer = app.listen(PORT, () => {
    console.log(
        `Servidor rodando na porta ${PORT}`
    );
});

// =====================================
// COMUNICAÇÃO EM TEMPO REAL
// =====================================

attachManagementRealtime(httpServer);

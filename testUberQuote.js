require("dotenv").config();

const mongoose = require("mongoose");
const Store = require("./models/stores");
const { createUberQuote } = require("./services/uber/uberQuotes");

const storeId = process.argv[2];

const dropoffAddress = {
  street: "Rua das Amoreiras",
  number: "248",
  complement: "",
  neighborhood: "Cosmos",
  city: "Rio de Janeiro",
  state: "RJ",
  zipCode: "23056630"
};

async function testUberQuote() {
  try {
    if (process.env.UBER_ENV !== "sandbox") {
      throw new Error("Este teste exige UBER_ENV=sandbox");
    }

    if (!storeId) {
      throw new Error("Informe o ID da loja no comando");
    }

    await mongoose.connect(process.env.MONGODB_URI);

    console.log("MongoDB conectado!");

    // Verifica o endereço cadastrado no banco
    const store = await Store.findById(storeId);

    if (!store) {
      throw new Error("Loja não encontrada");
    }

    console.log(
      "CEP da loja:",
      store.address?.zipCode || "NÃO CADASTRADO"
    );

    console.log(
      "CEP do destino:",
      dropoffAddress.zipCode || "NÃO INFORMADO"
    );

    console.log("\nSolicitando cotação Uber Direct...");

    const quote = await createUberQuote({
      storeId,
      dropoffAddress
    });

    console.log("\nCotação recebida com sucesso!");
    console.log("Quote ID:", quote.quoteId);
    console.log(
      "Frete:",
      quote.currency,
      (quote.feeInCents / 100).toFixed(2)
    );
    console.log(
      "Duração estimada:",
      quote.durationMinutes,
      "minutos"
    );
    console.log("Cotação expira em:", quote.expiresAt);
    console.log({
        quoteId: quote.quoteId,
        fee: quote.feeInCents,
        duration: quote.durationMinutes,
        pickupDuration: quote.pickupDurationMinutes,
        expires: quote.expiresAt
    });

  } catch (error) {
    console.error("\nErro no teste:", error.message);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

testUberQuote();
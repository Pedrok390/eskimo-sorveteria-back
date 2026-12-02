
const {
    createMercadoPagoAdapter
} = require("./providers/mercadoPago");

const manualAdapter = require(
    "./providers/manual"
);

// =====================================
// REGISTRAR ADAPTADORES
// =====================================

function createProviderAdapters({

    mercadoPagoGateway

} = {}) {

    const adapters = new Map();

    adapters.set(
        "manual",
        manualAdapter
    );

    if (mercadoPagoGateway) {

        adapters.set(

            "mercado_pago",

            createMercadoPagoAdapter(
                mercadoPagoGateway
            )
        );
    }

    // =================================
    // OBTER ADAPTADOR
    // =================================

    function getProviderAdapter(provider) {

        const adapter = adapters.get(provider);

        if (!adapter) {

            const error = new Error(
                "Adaptador de pagamento indisponível"
            );

            error.statusCode = 409;

            throw error;
        }

        return adapter;
    }

    return Object.freeze({

        getProviderAdapter

    });
}

module.exports = {

    createProviderAdapters

};

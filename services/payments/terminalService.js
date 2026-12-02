
const mongoose = require("mongoose");

const PaymentTerminal = require(
    "../../models/paymentTerminals"
);

function terminalError(message) {

    const error = new Error(message);

    error.statusCode = 400;

    return error;
}

// =====================================
// VALIDAR MAQUININHA
// =====================================

async function resolvePaymentTerminal({

    terminalId = null,

    storeId,

    method,

    provider,

    session

}) {

    // Pagamentos integrados não utilizam
    // maquininhas manuais cadastradas.

    if (provider !== "manual") {

        if (terminalId) {
            throw terminalError(
                "Terminal manual incompatível com o provedor"
            );
        }

        return null;
    }

    // Dinheiro não utiliza maquininha.

    if (method === "cash") {

        if (terminalId) {
            throw terminalError(
                "Pagamento em dinheiro não utiliza maquininha"
            );
        }

        return null;
    }

    // Crédito e débito exigem terminal.

    if (!terminalId) {

        if (["credit", "debit"].includes(method)) {

            throw terminalError(
                "Selecione uma maquininha"
            );
        }

        return null;
    }

    if (!mongoose.isValidObjectId(terminalId)) {

        throw terminalError(
            "Identificador da maquininha inválido"
        );
    }

    const terminal = await PaymentTerminal.findOne({

        _id: terminalId,

        store: storeId,

        active: true,

        processingMode: "manual"

    }).session(session);

    if (!terminal) {

        throw terminalError(
            "Maquininha indisponível nesta unidade"
        );
    }

    if (!terminal.supportedMethods.includes(method)) {

        throw terminalError(
            "A maquininha não aceita esta forma de pagamento"
        );
    }

    return terminal;
}

// =====================================
// VALIDAR PARCELAMENTO
// =====================================

function validateInstallments(method, installments) {

    if (method === "credit") {

        if (
            !Number.isSafeInteger(installments) ||
            installments < 1 ||
            installments > 24
        ) {
            throw terminalError(
                "Quantidade de parcelas inválida"
            );
        }

        return installments;
    }

    if (installments != null) {

        throw terminalError(
            "Parcelamento permitido apenas no crédito"
        );
    }

    return null;
}

module.exports = {

    resolvePaymentTerminal,

    validateInstallments

};

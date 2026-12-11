const { moveFactoryReceivingRecordStock, applyFactoryReceivingStockReview } = require("../services/factoryOrders/stockPosting");

const { validateFactoryDeliveryResponse, factoryDeliveryLookupEnabled } = require("../services/factoryOrders/deliveryLookup");

const { reserveFactoryOrderDispatch, transitionFactoryOrderDispatch } = require("../services/factoryOrders/dispatchState");

const { factoryEmailPreviewError, buildFactoryOrderEmailPreview } = require("../services/factoryOrders/emailPreview");
const { factoryOrderEmailDeliveryPolicy, factoryRealEmailTestEnvironment } = require("../utils/factoryOrders/emailPolicy");

const {
    prepareOrder,
    assertActiveTemplate,
    mappingSummary
} = require("../services/factoryOrders/preparation");

const {
    scope,
    handleError,
    noCache
} = require("../utils/factoryOrders/access");

const {
    fail,
    validId,
    validateBody,
    validRevision,
    normalizeInput,
    creationHash,
    normalizeDescription
} = require("../utils/factoryOrders/validation");

const { factoryOrderDisplayStatus } = require("../utils/factoryOrders/status");

const { createHash } = require("node:crypto");

const FactoryOrder = require(
    "../models/factoryOrders"
);

const FactoryTemplate = require(
    "../models/factoryTemplates"
);

const Mapping = require(
    "../models/factoryProductMappings"
);

const Supplier = require(
    "../models/suppliers"
);

const StoreProduct = require(
    "../models/storeProducts"
);

require("../models/products");

const { calculateFactoryOrder } = require("../utils/factoryOrderCalculator");

// =====================================
// VALIDACAO E SEGURANCA
// =====================================















// =====================================
// NORMALIZAR PEDIDO
// =====================================







// =====================================
// MODELO VIGENTE
// =====================================





// =====================================
// SNAPSHOT DAS VINCULACOES
// =====================================



// =====================================
// PREPARAR PEDIDO
// =====================================





// =====================================
// SERIALIZACAO
// =====================================

const { serializeFactoryDispatch, serializeFactoryDispatchSummary, serializeFactoryEmailDelivery } = require("../utils/factoryOrders/dispatchSerialization");

const factoryOrderOperations = require("./factoryOrders/operations");

module.exports.previewFactoryOrder = factoryOrderOperations.previewFactoryOrder;

module.exports.createFactoryOrder = factoryOrderOperations.createFactoryOrder;

module.exports.getFactoryOrders = factoryOrderOperations.getFactoryOrders;

module.exports.getFactoryOrder = factoryOrderOperations.getFactoryOrder;

module.exports.updateFactoryOrder = factoryOrderOperations.updateFactoryOrder;

module.exports.cancelFactoryOrder = factoryOrderOperations.cancelFactoryOrder;


// =====================================
// DOWNLOAD DO PEDIDO DA FABRICA
// =====================================

module.exports.downloadFactoryOrderWorkbook =
    require("./factoryOrders/workbook").downloadFactoryOrderWorkbook;

// =====================================
// CONFIGURACAO DE EMAIL DA FABRICA
// =====================================

const {
    factoryEmailValidationError,
    normalizeFactoryEmail,
    factoryEmailScope,
    serializeFactoryEmailSettings
} = require("../utils/factoryOrders/emailSettings");

const factoryOrderEmailSettings = require("./factoryOrders/emailSettings");

module.exports.getFactoryOrderEmailSettings = factoryOrderEmailSettings.getFactoryOrderEmailSettings;

module.exports.updateFactoryOrderEmailSettings = factoryOrderEmailSettings.updateFactoryOrderEmailSettings;

// =====================================
// PREVIA DE ENVIO DO PEDIDO DA FABRICA
// =====================================





// =====================================
// ROTA DE PREVIA
// =====================================

module.exports.previewFactoryOrderEmail =
    require("./factoryOrders/emailPreview").previewFactoryOrderEmail;



// =====================================
// CONTROLE PERSISTENTE DE ENVIO
// =====================================



// =====================================
// TRANSICAO ATOMICA DE ESTADO
// =====================================



// Funcoes internas. Nenhuma rota publica
// de reserva ou envio nesta etapa.

module.exports.factoryOrderDispatchInternals =
    Object.freeze({

        reserveFactoryOrderDispatch,

        transitionFactoryOrderDispatch
    });



// =====================================
// POLITICA DE ENVIO POR AMBIENTE
// =====================================



// =====================================
// SERIALIZAR SITUACAO DO ENVIO
// =====================================



// =====================================
// CONSULTAR SITUACAO DO ENVIO
// =====================================

module.exports.getFactoryOrderEmailStatus =
    require("./factoryOrders/emailDelivery").getFactoryOrderEmailStatus;

// =====================================
// ENVIO COM LIMITE DE ESPERA
// =====================================



// =====================================
// ENVIAR PEDIDO
// =====================================

module.exports.sendFactoryOrderEmail =
    require("./factoryOrders/emailSend").sendFactoryOrderEmail;




// =====================================
// RESUMO DO ENVIO PARA O HISTORICO
// =====================================










// =====================================
// VALIDAR RESPOSTA DO PROVEDOR
// =====================================



// =====================================
// POLITICA DE CONSULTA POR AMBIENTE
// =====================================



// =====================================
// CONSULTA SOMENTE DE LEITURA AO RESEND
// =====================================



// =====================================
// ATUALIZAR ENTREGA DO PEDIDO
// =====================================

module.exports.refreshFactoryOrderEmailDelivery =
    require("./factoryOrders/emailDelivery").refreshFactoryOrderEmailDelivery;

// Validador disponível para testes locais.

module.exports.factoryDeliveryInternals =
    Object.freeze({

        validateFactoryDeliveryResponse,

        factoryDeliveryLookupEnabled
    });



// =====================================
// POLITICA DE RECUPERACAO
// =====================================

const factoryOrderRecovery = require("./factoryOrders/emailRecovery");

module.exports.getFactoryOrderEmailRecovery = factoryOrderRecovery.getFactoryOrderEmailRecovery;

module.exports.releaseFactoryOrderEmailDispatch = factoryOrderRecovery.releaseFactoryOrderEmailDispatch;

module.exports.factoryRecoveryInternals = factoryOrderRecovery.factoryRecoveryInternals;

// =====================================
// RECEBIMENTO FISICO DOS PEDIDOS
// =====================================

const { factoryReceiptError, findFactoryReceiptOrder, factoryReceiptOrderItems, projectFactoryReceiptStock, calculateFactoryReceipt } = require("../services/factoryOrders/receivingCalculation");

const factoryReceivingPreview = require("./factoryOrders/receivingPreview");

module.exports.getFactoryOrderReceiving = factoryReceivingPreview.getFactoryOrderReceiving;

module.exports.previewFactoryOrderReceiving = factoryReceivingPreview.previewFactoryOrderReceiving;

module.exports.factoryReceiptInternals = factoryReceivingPreview.factoryReceiptInternals;

// =====================================
// HISTORICO DE RECEBIMENTOS PARCIAIS
// =====================================

const { factoryStockPostingEnabled } = require("../utils/factoryOrders/stockPostingPolicy");

const { factoryReceivingState, summarizeFactoryReceiving, serializeFactoryReceivingRecord, factoryReceivingResponse } = require("../services/factoryOrders/receivingHistory");

const factoryReceivingRecords = require("./factoryOrders/receivingRecords");

module.exports.getFactoryReceivingRecords = factoryReceivingRecords.getFactoryReceivingRecords;

module.exports.createFactoryReceivingRecord = factoryReceivingRecords.createFactoryReceivingRecordHandler(applyFactoryReceivingStockReview);

module.exports.factoryReceivingInternals =
    Object.freeze({

        summarizeFactoryReceiving
    });

// =====================================
// APROVACAO DE RECEBIMENTOS DA FABRICA
// =====================================

module.exports.reviewFactoryReceivingRecord =
    require("./factoryOrders/receivingReview").createFactoryReceivingReviewHandler(applyFactoryReceivingStockReview);





module.exports.factoryOrderDisplayStatus =
    factoryOrderDisplayStatus;



// =====================================
// ENTRADA DE MERCADORIAS DA FABRICA
// =====================================



// Disponível para os testes internos.
// Ainda não conectado à rota de aprovação.

module.exports.factoryStockInternals =
    Object.freeze({

        moveFactoryReceivingRecordStock
    });







module.exports.factoryStockReviewInternals = Object.freeze({
    applyFactoryReceivingStockReview,
    factoryStockPostingEnabled
});





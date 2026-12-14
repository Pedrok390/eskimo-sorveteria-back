const mongoose = require("mongoose");

const loginCodeSchema = new mongoose.Schema({
  customer: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Client",
    required: true
  },

  type: {
    type: String,
    enum: ["email", "sms"],
    required: true
  },

  codeHash: {
    type: String,
    required: true
  },

  expiresAt: {
    type: Date,
    required: true
  },

  attempts: {
    type: Number,
    default: 0
  }
});


// =====================================
// CONTROLE DE EMISSAO E CONSUMO
// =====================================

loginCodeSchema.add({

    issueId: {
        type: String
    },

    issuedAt: {
        type: Date
    },

    consumedAt: {
        type: Date
    },

    status: {
        type: String,
        enum: [
            "active",
            "consumed",
            "failed"
        ],
        default: "active"
    }
});

// Exclusao automatica dos registros expirados.
// A validacao do prazo continua no servico.

loginCodeSchema.index(
    { expiresAt: 1 },
    { expireAfterSeconds: 0 }
);

module.exports = mongoose.model(
    "LoginCode",
    loginCodeSchema
);


const mongoose = require("mongoose");

// =====================================
// CADASTRO GERAL DAS CATEGORIAS
// =====================================

const categorySchema = new mongoose.Schema(
    {
        name: {
            type: String,
            required: true
        }
    },
    {
        timestamps: true
    }
);

categorySchema.index(
    { name: 1 },
    { unique: true }
);

module.exports = mongoose.model(
    "Category",
    categorySchema
);

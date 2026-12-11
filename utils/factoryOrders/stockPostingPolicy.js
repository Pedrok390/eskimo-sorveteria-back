const { isApprovalEnvironment } = require("../../config/environment");

function factoryStockPostingEnabled() {
    const mongoose = require("mongoose");
    return isApprovalEnvironment(mongoose.connection);
}

module.exports = { factoryStockPostingEnabled };


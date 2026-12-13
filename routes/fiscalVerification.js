"use strict";

const router = require("express").Router({

    mergeParams: true
});

const {

    getStatus,

    getHistory,

    runAutomatic,

    recordManual

} = require("../controllers/fiscalVerification");

// As permissoes e o ambiente sao
// validados antes da entrada neste router.

router.get("/", getStatus);

router.get("/history", getHistory);

router.post("/automatic", runAutomatic);

router.post("/manual", recordManual);

module.exports = router;

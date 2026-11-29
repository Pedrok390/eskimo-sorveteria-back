const router = require("express").Router();

const {
  getStores,
  getStoreById,
  createStore,
  updateOnlineOrderSettings,
  getPublicPaymentMethods
} = require("../controllers/stores");

const {
    getStoreCatalog
} = require("../controllers/catalog");
const auth = require("../middlewares/auth");
const owner = require("../middlewares/owner");

router.get(
  "/:storeId/catalog",
  getStoreCatalog
);

router.get("/", auth, getStores);

router.get(
    "/:storeId/payment-methods",
    getPublicPaymentMethods
);

router.patch(
  "/:storeId/online-settings",
  auth,
  owner,
  updateOnlineOrderSettings
);

router.get("/:storeId", auth, getStoreById);

router.post("/", auth, owner, createStore);



module.exports = router;
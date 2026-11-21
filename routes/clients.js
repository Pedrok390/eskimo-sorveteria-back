const router = require("express").Router();

const auth = require("../middlewares/auth");
const customerAuth = require("../middlewares/customerAuth");

const { 
    checkClient,
    createClient, 
    sendEmailCode, 
    verifyEmailCode, 
    loginClientWithPassword,
    getCurrentClient,
 } = require('../controllers/users')

 const {
  updateMyData,
  addMyAddress,
  updateMyAddress,
  deleteMyAddress
} = require("../controllers/clientAccount");

const {
  searchAddresses
} = require("../controllers/addressSearch");
router.post('/', checkClient)
router.post('/signup', createClient)
router.post("/login/email/send-code", sendEmailCode);
router.post("/login/email/verify-code", verifyEmailCode);
router.post("/login/password", loginClientWithPassword);
router.get("/me", customerAuth, getCurrentClient);

router.patch("/me", customerAuth, updateMyData);
router.post("/me/addresses",customerAuth,addMyAddress);
router.patch("/me/addresses/:addressId",customerAuth,updateMyAddress);

router.delete(
  "/me/addresses/:addressId",
  customerAuth,
  deleteMyAddress
);
router.get(
  "/addresses/search",
  customerAuth,
  searchAddresses
);
module.exports = router
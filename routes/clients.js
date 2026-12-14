const router = require("express").Router();

const { customerAuthProtection } = require("../middlewares/customerAuthProtection");

const auth = require("../middlewares/auth");
const customerAuth = require("../middlewares/customerAuth");

const {
    checkClient,
    createClient,
    sendEmailCode,
    verifyEmailCode,
    loginClientWithPassword,
    getCurrentClient,
    logoutCustomer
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
router.post(
    "/",
    ...customerAuthProtection.check,
    checkClient
);
router.post(
    "/signup",
    ...customerAuthProtection.signup,
    createClient
);
router.post(
    "/login/email/send-code",
    ...customerAuthProtection.sendCode,
    sendEmailCode
);
router.post(
    "/login/email/verify-code",
    ...customerAuthProtection.verifyCode,
    verifyEmailCode
);
router.post(
    "/login/password",
    ...customerAuthProtection.password,
    loginClientWithPassword
);
router.get("/me", customerAuth, getCurrentClient);

router.patch("/me", customerAuth, updateMyData);
router.post("/me/addresses",customerAuth,addMyAddress);
router.patch("/me/addresses/:addressId",customerAuth,updateMyAddress);

router.delete(
  "/me/addresses/:addressId",
  customerAuth,
  deleteMyAddress
);

const { rateLimit } = require("express-rate-limit");

const addressSearchLimiter = rateLimit({

    windowMs: 60 * 1000,

    limit: 60,

    standardHeaders: "draft-7",

    legacyHeaders: false,

    keyGenerator: req =>
        "customer:" + String(req.client._id),

    message: {
        code: "ADDRESS_SEARCH_RATE_LIMIT",
        message:
            "Muitas pesquisas de endere\u00e7os. Aguarde alguns instantes."
    }
});


router.get(
    "/addresses/search",
    customerAuth,
    addressSearchLimiter,
    searchAddresses
);
router.post(

    "/logout",

    customerAuth,

    logoutCustomer
);


const {
    createCustomerAuthProtection
} = require("../middlewares/customerAuthProtection");

const {
    requestPasswordReset,
    verifyPasswordResetCode,
    resetPassword
} = require("../controllers/customerPasswordReset");

router.post(

    "/password/reset/request",

    ...createCustomerAuthProtection(
        "sendCode"
    ),

    requestPasswordReset
);

router.post(

    "/password/reset/verify",

    ...createCustomerAuthProtection(
        "verifyCode"
    ),

    verifyPasswordResetCode
);

router.post(

    "/password/reset/confirm",

    ...createCustomerAuthProtection(
        "password"
    ),

    resetPassword
);


const {

    requestRegistrationCode,

    verifyRegistrationCode

} = require("../controllers/customerRegistration");

router.post(

    "/signup/send-code",

    ...createCustomerAuthProtection(
        "sendCode"
    ),

    requestRegistrationCode
);

router.post(

    "/signup/verify-code",

    ...createCustomerAuthProtection(
        "verifyCode"
    ),

    verifyRegistrationCode
);

module.exports = router;

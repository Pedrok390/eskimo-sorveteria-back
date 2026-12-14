"use strict";

const { sendAuthEmail } = require("../utils/customerAuthEmail");


const bcrypt = require("bcryptjs");

const Client = require("../models/clients");

const RegistrationCode =
    require("../models/customerRegistrationCode");

const RegistrationGrant =
    require("../models/customerRegistrationGrant");

const resend = require("../utils/resend");

const {

    createCustomerLoginCodeService

} = require("../services/customerLoginCode");

const {

    deriveRegistrationSecret,

    createCustomerRegistrationService

} = require("../services/customerRegistration");

function getService() {

    const baseSecret =

        process.env.CUSTOMER_REGISTRATION_CODE_SECRET ||

        process.env.CUSTOMER_LOGIN_CODE_SECRET ||

        process.env.JWT_SECRET;

    const codes =
        createCustomerLoginCodeService({

            LoginCode: RegistrationCode,

            secret: deriveRegistrationSecret(baseSecret),

            async deliver({ customer, code }) {

                const response = await sendAuthEmail(resend, "registration", code, {

                    from: process.env.EMAIL_FROM,

                    to: customer.email,

                    subject: "Confirme seu cadastro - Eskimó Campinho",

                    text: [

                        "Bem-vindo à Eskimó!",

                        "",

                        "Seu código de confirmação de cadastro é:",

                        "",

                        code,

                        "",

                        "Este código é válido por 5 minutos.",

                        "",

                        "Não compartilhe seu código com ninguém.",

                        "",

                        "Se você não solicitou o cadastro, ignore este e-mail."

                    ].join("\n")
                });

                if (

                    response?.error ||

                    !response?.data?.id

                ) {

                    throw new Error(
                        "Falha no envio do codigo de cadastro."
                    );
                }

                return response;
            }
        });

    return createCustomerRegistrationService({

        Client,

        codes,

        RegistrationGrant,

        hashPassword:

            password => bcrypt.hash(password, 10)
    });
}

async function respond(req, res, next, operation) {

    try {

        res.setHeader(
            "Cache-Control",
            "no-store"
        );

        const result = await operation(

            getService()
        );

        const {

            status,

            ...body

        } = result;

        return res.status(status).send(body);

    } catch (error) {

        return next(error);
    }
}

module.exports.requestRegistrationCode = (

    req,

    res,

    next

) => respond(

    req,

    res,

    next,

    service => service.request(req.body.email)
);

module.exports.verifyRegistrationCode = (

    req,

    res,

    next

) => respond(

    req,

    res,

    next,

    service => service.verify({

        email: req.body.email,

        code: req.body.code
    })
);

module.exports.createClient = (

    req,

    res,

    next

) => respond(

    req,

    res,

    next,

    service => service.register({

        name: req.body.name,

        email: req.body.email,

        password: req.body.password,

        phone: req.body.phone,

        registrationToken:

            req.body.registrationToken
    })
);

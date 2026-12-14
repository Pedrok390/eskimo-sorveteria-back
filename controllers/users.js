const { sendAuthEmail } = require("../utils/customerAuthEmail");

const { getCustomerSessionService } = require("../services/customerSession");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

const User = require("../models/users");
const Client = require('../models/clients');
const LoginCode = require("../models/loginCode");
const resend = require('../utils/resend')

const {
    createCustomerLoginCodeService
} = require("../services/customerLoginCode");

const { maskEmail, maskPhone } = require('../utils/masks')

module.exports.createEmployee = async (req, res, next) => {
  try {
    const {
      name,
      email,
      password
    } = req.body;

    const existingUser = await User.findOne({ email });

    if (existingUser) {
      return res.status(409).send({
        message: "Já existe um usuário com esse e-mail"
      });
    }

    const hash = await bcrypt.hash(password, 10);

    const user = await User.create({
      name,
      email,
      password: hash,

      role: "employee"
    });

    res.status(201).send({
      _id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      active: user.active
    });

  } catch (error) {
    next(error);
  }
};
const managementAuthentication =
    require("./managementAuthentication");

module.exports.login =
    managementAuthentication.login;

module.exports.getCurrentUser =
    managementAuthentication.getCurrentUser;

module.exports.getEmployees = (req, res, next) => {
  User.find({
    role: "employee"
  })
    .then((employees) => {
      res.send(employees);
    })
    .catch(next);
};
module.exports.disableEmployee = (req, res, next) => {
  User.findOneAndUpdate(
    {
      _id: req.params.userId,
      role: "employee"
    },
    {
      active: false
    },
    {
      new: true
    }
  )
    .then((user) => {
      if (!user) {
        return res.status(404).send({
          message: "Funcionário não encontrado"
        });
      }

      return res.status(201).send(user);
    })
    .catch(next);
};
module.exports.enableEmployee = (req, res, next) => {
  User.findOneAndUpdate(
    {
      _id: req.params.userId,
      role: "employee"
    },
    {
      active: true
    },
    {
      new: true
    }
  )
    .then((user) => {
      if (!user) {
        return res.status(404).send({
          message: "Funcionário não encontrado"
        });
      }

      return res.send(user);
    })
    .catch(next);
};

//Clientes

module.exports.checkClient = (req, res, next) => {
  const { email } = req.body;

  Client.findOne({ email })
    .then((client) => {
      if(!client){
        const exists = false
        res.send(exists);
      }
      else{
        res.send({
          exists: true,

          customer : {
            email: maskEmail(client.email),
            phone: maskPhone(client.phone)
          }
        });
      }
    })
    .catch(next);
};

module.exports.createClient =
    require("./customerRegistration").createClient;

async function createCustomerToken(customer) {

    return getCustomerSessionService()
        .issue(customer);
}

module.exports.getCurrentClient = (req, res) => {
  const client = req.client;

  return res.send({
    _id: client._id,
    name: client.name,
    email: client.email,
    phone: client.phone,
    addresses: client.addresses,
    createdAt: client.createdAt
  });
};
module.exports.loginClientWithPassword = async (req, res, next) => {
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).send({
      message: "E-mail e senha são obrigatórios"
    });
  }

  try {
    const normalizedEmail = email.trim().toLowerCase();

    const customer = await Client.findUserByCredentials(
      normalizedEmail,
      password
    );

    if (!customer.active) {
      return res.status(403).send({
        message: "Conta desativada"
      });
    }

    const token = await createCustomerToken(customer);

    return res.send({ token });
  } catch (error) {
    if (error.message === "Senha ou e-mail incorreto") {
      return res.status(401).send({
        message: "Credenciais inválidas"
      });
    }

    return next(error);
  }
};

// =====================================
// AUTENTICACAO DO CLIENTE POR EMAIL
// =====================================

function getCustomerLoginCodeService() {

    return createCustomerLoginCodeService({

        LoginCode,

        secret:
            process.env.CUSTOMER_LOGIN_CODE_SECRET ||
            process.env.JWT_SECRET,

        async deliver({ customer, code }) {

            const response = await sendAuthEmail(resend, "login", code, {

                from:
                    "Eskimó Sorveteria <" +
                    process.env.EMAIL_FROM +
                    ">",

                to: customer.email,

                subject: "Seu código de acesso - Eskimó Campinho",

                html: [
                    '<div style="font-family:Arial,sans-serif;max-width:500px;margin:auto">',
                    '<h2>Seu código de acesso - Eskimó Campinho</h2>',
                    '<p>Use o código abaixo para entrar na sua conta:</p>',
                    '<div style="font-size:32px;font-weight:bold;letter-spacing:8px;margin:30px 0">',
                    code,
                    '</div>',
                    '<p>O código expira em 5 minutos.</p>',
                    '<p>Se você não solicitou este código, ignore este e-mail.</p>',
                    '</div>'
                ].join("")
            });

            if (
                response?.error ||
                !response?.data?.id
            ) {

                throw new Error(
                    "Falha no envio do codigo."
                );
            }
        }
    });
}

// =====================================
// ENVIAR CODIGO
// =====================================

module.exports.sendEmailCode = async (
    req,
    res,
    next
) => {

    try {

        const customer = await Client.findOne({

            email: req.body.email
        });

        const service =
            getCustomerLoginCodeService();

        const {
            status,
            ...body
        } = await service.issue(customer);

        return res.status(status).send(body);

    } catch (error) {

        return next(error);
    }
};

// =====================================
// VALIDAR CODIGO
// =====================================

module.exports.verifyEmailCode = async (
    req,
    res,
    next
) => {

    try {

        const {
            email,
            code
        } = req.body;

        const customer =
            await Client.findOne({ email });

        const service =
            getCustomerLoginCodeService();

        const result =
            await service.verify(
                customer,
                code
            );

        if (!result.verified) {

            return res.status(result.status).send({

                code: result.code,

                message: result.message
            });
        }

        // Conferir novamente a situacao da conta
        // antes de emitir o token.

        const activeCustomer =
            await Client.findOne({

                _id: customer._id,

                active: true
            });

        if (!activeCustomer) {

            return res.status(403).send({

                message: "Conta desativada."
            });
        }

        if (

            (activeCustomer.passwordVersion ?? 0) !==
            (customer.passwordVersion ?? 0)

        ) {

            return res.status(401).send({

                code: "LOGIN_CODE_INVALID",

                message:
                    "Solicite um novo código de acesso."
            });
        }

        const token = await createCustomerToken(activeCustomer);

        return res.send({

            token
        });

    } catch (error) {

        return next(error);
    }
};


// =====================================
// ENCERRAR SESSAO DO CLIENTE
// =====================================

module.exports.logoutCustomer = async (
    req,
    res
) => {

    try {

        await getCustomerSessionService()
            .revoke(req.customerSession);

        return res.send({

            message:
                "Sessao encerrada com sucesso."
        });

    } catch {

        return res.status(503).send({

            code:
                "CUSTOMER_LOGOUT_UNAVAILABLE",

            message:
                "Nao foi possivel encerrar a sessao no servidor."
        });
    }
};

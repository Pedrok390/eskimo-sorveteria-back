"use strict";

const crypto = require("node:crypto");

const GRANT_SECONDS = 600;

function hashGrant(token) {

    return crypto
        .createHash("sha256")
        .update(token)
        .digest("hex");
}

// Identidade deterministica da tentativa
// de cadastro, sem criar um cliente.
//
// O formato de 24 caracteres hexadecimais
// permite reutilizar o modelo ObjectId
// empregado pelo servico de codigos.

function registrationIdentity(email) {

    return {

        _id: crypto
            .createHash("sha256")
            .update("eskimo-registration-v1:")
            .update(email)
            .digest("hex")
            .slice(0, 24),

        email,

        active: true
    };
}

function deriveRegistrationSecret(secret) {

    if (

        typeof secret !== "string" ||

        !secret.trim()

    ) {

        throw new Error(
            "Segredo de cadastro nao configurado."
        );
    }

    return crypto
        .createHmac("sha256", secret)
        .update("eskimo-customer-registration-v1")
        .digest("hex");
}

function createCustomerRegistrationService({

    Client,

    codes,

    RegistrationGrant,

    hashPassword,

    now = Date.now

}) {

    function existingAccount() {

        return {

            status: 409,

            code: "CUSTOMER_EMAIL_ALREADY_REGISTERED",

            message:
                "Já existe uma conta para este e-mail. Entre na sua conta."
        };
    }

    function invalidGrant() {

        return {

            status: 401,

            code: "REGISTRATION_GRANT_INVALID",

            message:
                "Confirme seu e-mail novamente para concluir o cadastro."
        };
    }

    // =================================
    // SOLICITAR CODIGO
    // =================================

    async function request(email) {

        if (await Client.exists({ email })) {

            return existingAccount();
        }

        return codes.issue(

            registrationIdentity(email)
        );
    }

    // =================================
    // CONFIRMAR CODIGO
    // =================================

    async function verify({

        email,

        code

    }) {

        if (await Client.exists({ email })) {

            return existingAccount();
        }

        const result = await codes.verify(

            registrationIdentity(email),

            code
        );

        if (!result.verified) {

            return {

                status: result.status,

                code: result.code,

                message: result.message
            };
        }

        // O codigo original ja foi consumido.
        // A autorizacao nao permite login.

        const registrationToken =
            crypto.randomBytes(32).toString("hex");

        const timestamp = now();

        await RegistrationGrant.create({

            _id: hashGrant(registrationToken),

            email,

            verifiedAt: new Date(timestamp),

            expiresAt: new Date(

                timestamp + GRANT_SECONDS * 1000
            )
        });

        return {

            status: 200,

            code: "REGISTRATION_EMAIL_VERIFIED",

            message: "E-mail confirmado com sucesso.",

            registrationToken,

            expiresInSeconds: GRANT_SECONDS
        };
    }

    // =================================
    // CONCLUIR CADASTRO
    // =================================

    async function register({

        name,

        email,

        password,

        phone,

        registrationToken

    }) {

        if (

            typeof registrationToken !== "string" ||

            !/^[a-f0-9]{64}$/.test(registrationToken)

        ) {

            return invalidGrant();
        }

        const filter = {

            _id: hashGrant(registrationToken),

            email,

            expiresAt: {

                $gt: new Date(now())
            }
        };

        const grant =
            await RegistrationGrant.findOne(filter);

        if (!grant) {

            return invalidGrant();
        }

        if (await Client.exists({ email })) {

            return existingAccount();
        }

        // A validacao dos dados cadastrais
        // acontece no middleware de signup.

        const passwordHash =
            await hashPassword(password);

        // Revalidar expiracao apos bcrypt.

        filter.expiresAt.$gt =
            new Date(now());

        // Consumo atomico: apenas uma
        // requisicao pode utilizar a autorizacao.

        const consumed =
            await RegistrationGrant.findOneAndDelete(
                filter
            );

        if (!consumed) {

            return invalidGrant();
        }

        let customer;

        try {

            customer = await Client.create({

                name,

                email,

                password: passwordHash,

                phone,

                emailVerifiedAt: consumed.verifiedAt
            });

        } catch (error) {

            // O indice unico de email protege
            // contra cadastros concorrentes.

            if (error?.code === 11000) {

                return existingAccount();
            }

            throw error;
        }

        // Nao retornar senha, autorizacao
        // temporaria ou JWT.

        return {

            status: 201,

            _id: customer._id,

            email: customer.email,

            name: customer.name
        };
    }

    return {

        request,

        verify,

        register
    };
}

module.exports = {

    GRANT_SECONDS,

    hashGrant,

    registrationIdentity,

    deriveRegistrationSecret,

    createCustomerRegistrationService
};

"use strict";

const test = require("node:test");

const assert = require(
    "node:assert/strict"
);

const express = require("express");

const {

    policies,

    emailKey,

    createCustomerAuthProtection

} = require(
    "../middlewares/customerAuthProtection"
);

async function withServer(
    operation,
    policy,
    callback
) {

    const app = express();

    app.use(express.json());

    let controllerCalls = 0;

    app.post(

        "/auth",

        ...createCustomerAuthProtection(
            operation,
            policy
        ),

        (req, res) => {

            controllerCalls++;

            res.send({

                success: true,

                email: req.body.email
            });
        }
    );

    const server = await new Promise(
        (resolve, reject) => {

            const instance = app.listen(
                0,
                "127.0.0.1",
                () => resolve(instance)
            );

            instance.once(
                "error",
                reject
            );
        }
    );

    const address = server.address();

    async function request(body) {

        return fetch(

            "http://127.0.0.1:" +
            address.port +
            "/auth",

            {

                method: "POST",

                headers: {

                    "Content-Type":
                        "application/json"
                },

                body: JSON.stringify(body)
            }
        );
    }

    try {

        await callback({

            request,

            getControllerCalls:
                () => controllerCalls
        });

    } finally {

        await new Promise(
            (resolve, reject) => {

                server.close(error => {

                    if (error) {

                        reject(error);

                    } else {

                        resolve();
                    }
                });

                server.closeAllConnections?.();
            }
        );
    }
}

test("Politicas possuem limites definidos", () => {

    assert.equal(
        policies.password.emailLimit,
        10
    );

    assert.equal(
        policies.sendCode.emailLimit,
        3
    );
});

test("Chave do email nao expoe email original", () => {

    const email = "cliente@example.test";

    const key = emailKey({

        body: {
            email
        }
    });

    assert.match(
        key,
        /^[a-f0-9]{64}$/
    );

    assert.notEqual(key, email);
});

test("Dados invalidos nao chegam ao controller", async () => {

    await withServer(

        "check",

        {

            windowMs: 60000,

            ipLimit: 10
        },

        async ({
            request,
            getControllerCalls
        }) => {

            const response = await request({

                email: {
                    invalid: true
                }
            });

            assert.equal(
                response.status,
                400
            );

            assert.equal(
                getControllerCalls(),
                0
            );

            await response.json();
        }
    );
});

test("Email normalizado antes do controller", async () => {

    await withServer(

        "check",

        {

            windowMs: 60000,

            ipLimit: 10
        },

        async ({ request }) => {

            const response = await request({

                email:
                    " CLIENTE@EXAMPLE.TEST "
            });

            const data = await response.json();

            assert.equal(
                response.status,
                200
            );

            assert.equal(

                data.email,

                "cliente@example.test"
            );

            assert.equal(

                response.headers.get(
                    "cache-control"
                ),

                "no-store"
            );
        }
    );
});

test("Limite por IP bloqueia excesso de requisicoes", async () => {

    await withServer(

        "check",

        {

            windowMs: 60000,

            ipLimit: 2
        },

        async ({
            request,
            getControllerCalls
        }) => {

            for (let index = 0; index < 2; index++) {

                const response = await request({

                    email:
                        "cliente" +
                        index +
                        "@example.test"
                });

                assert.equal(
                    response.status,
                    200
                );

                await response.json();
            }

            const blocked = await request({

                email:
                    "outro@example.test"
            });

            assert.equal(
                blocked.status,
                429
            );

            const data = await blocked.json();

            assert.equal(

                data.code,

                "CUSTOMER_AUTH_RATE_LIMIT"
            );

            assert.equal(
                getControllerCalls(),
                2
            );

            assert.ok(
                blocked.headers.get(
                    "retry-after"
                )
            );
        }
    );
});

test("Limite por email considera normalizacao", async () => {

    await withServer(

        "sendCode",

        {

            windowMs: 60000,

            ipLimit: 10,

            emailLimit: 2
        },

        async ({
            request,
            getControllerCalls
        }) => {

            for (const email of [

                "cliente@example.test",

                " CLIENTE@EXAMPLE.TEST "

            ]) {

                const response = await request({
                    email
                });

                assert.equal(
                    response.status,
                    200
                );

                await response.json();
            }

            const blocked = await request({

                email:
                    "cliente@example.test"
            });

            assert.equal(
                blocked.status,
                429
            );

            await blocked.json();

            const other = await request({

                email:
                    "outro@example.test"
            });

            assert.equal(
                other.status,
                200
            );

            await other.json();

            assert.equal(
                getControllerCalls(),
                3
            );
        }
    );
});

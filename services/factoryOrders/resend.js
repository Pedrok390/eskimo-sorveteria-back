async function requestFactoryResend(
    payload,
    idempotencyKey
) {

    const resend =
        require("../../utils/resend");

    let timeout;

    try {

        const deadline =
            new Promise((resolve, reject) => {

                timeout = setTimeout(() => {

                    reject(
                        new Error(
                            "PROVIDER_TIMEOUT"
                        )
                    );

                }, 30000);
            });

        const result =
            await Promise.race([

                resend.emails.send(

                    payload,

                    {
                        idempotencyKey
                    }
                ),

                deadline
            ]);

        if (
            result?.error ||
            typeof result?.data?.id !== "string" ||
            !/^[a-zA-Z0-9_-]{1,200}$/
                .test(result.data.id)
        ) {

            throw new Error(
                "PROVIDER_NOT_CONFIRMED"
            );
        }

        return result.data.id;

    } finally {

        clearTimeout(timeout);
    }
}

module.exports = { requestFactoryResend };


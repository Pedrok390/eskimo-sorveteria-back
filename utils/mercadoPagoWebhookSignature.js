"use strict";

const {
    createHash,
    createHmac,
    timingSafeEqual
} = require("node:crypto");

function verifyMercadoPagoSignature(req, secret) {

    const signature = req.get("x-signature");
    const requestId = req.get("x-request-id");
    const paymentId = req.query["data.id"];

    if (

        typeof secret !== "string" ||

        !secret.trim() ||

        typeof signature !== "string" ||

        signature.length > 512 ||

        typeof requestId !== "string" ||

        !requestId.length ||

        requestId.length > 200 ||

        /[\u0000-\u0020\u007f;,]/.test(requestId) ||

        typeof paymentId !== "string" ||

        !/^\d{1,30}$/.test(paymentId)

    ) {

        return null;
    }

    const values = new Map();

    for (const part of signature.split(",")) {

        const index = part.indexOf("=");

        if (index < 1) {

            return null;
        }

        const key =
            part.slice(0, index).trim();

        const value =
            part.slice(index + 1).trim();

        if (key !== "ts" && key !== "v1") {

            continue;
        }

        if (values.has(key)) {

            return null;
        }

        values.set(key, value);
    }

    const ts = values.get("ts");

    const receivedHash = values.get("v1");

    if (

        !/^\d{1,16}$/.test(ts || "") ||

        !/^[a-f0-9]{64}$/i.test(receivedHash || "")

    ) {

        return null;
    }

    const manifest =

        "id:" + paymentId + ";" +

        "request-id:" + requestId + ";" +

        "ts:" + ts + ";";

    const expected =
        createHmac("sha256", secret)
            .update(manifest)
            .digest();

    const received =
        Buffer.from(receivedHash, "hex");

    if (!timingSafeEqual(expected, received)) {

        return null;
    }

    return {

        paymentId,

        eventKey:
            createHash("sha256")
                .update(manifest)
                .digest("hex")
    };
}

module.exports = {
    verifyMercadoPagoSignature
};

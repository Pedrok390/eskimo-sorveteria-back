"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createCashPreviewAttachment } =
    require("../services/fiscal/nfceCashPreview");

function fixture() {

    return {

        _id: "111111111111111111111111",

        storeId: "222222222222222222222222",

        saleType: "fiscal",

        fiscalRequested: true,

        environment: "test",

        totalInCents: 2750,

        status: "completed"
    };
}

test("Pedido sem NF nao chama servico fiscal", async () => {

    const sale = {

        ...fixture(),

        saleType: "order",

        fiscalRequested: false
    };

    const attach = createCashPreviewAttachment({

        enabled: () => true,

        prepare: () => assert.fail(),

        read: () => assert.fail()
    });

    assert.deepEqual(
        await attach(sale, "prepare"),
        sale
    );
});

test("Funcionalidade desabilitada preserva venda", async () => {

    const sale = fixture();

    const attach = createCashPreviewAttachment({

        enabled: () => false,

        prepare: () => assert.fail(),

        read: () => assert.fail()
    });

    assert.deepEqual(
        await attach(sale, "prepare"),
        sale
    );
});

test("Venda confirmada recebe resultado fiscal", async () => {

    const attach = createCashPreviewAttachment({

        enabled: () => true,

        prepare: async () => ({

            status: "signed_offline",

            authorized: false,

            transmitted: false
        }),

        read: () => assert.fail()
    });

    const result = await attach(
        fixture(),
        "prepare"
    );

    assert.equal(result.status, "completed");

    assert.equal(
        result.fiscalPreview.status,
        "signed_offline"
    );

    assert.equal(
        result.fiscalPreview.authorized,
        false
    );
});

test("Falha fiscal nao invalida venda financeira", async () => {

    const attach = createCashPreviewAttachment({

        enabled: () => true,

        prepare: async () => {

            throw Object.assign(
                new Error("Falha simulada"),
                { code: "NFCE_SIGNING_BUSY" }
            );
        },

        read: () => assert.fail()
    });

    const result = await attach(
        fixture(),
        "prepare"
    );

    assert.equal(result.status, "completed");

    assert.equal(result.totalInCents, 2750);

    assert.equal(
        result.fiscalPreview.status,
        "pending"
    );

    assert.equal(
        result.fiscalPreview.reason,
        "NFCE_SIGNING_BUSY"
    );
});

test("Consulta nao inicia preparacao fiscal", async () => {

    const attach = createCashPreviewAttachment({

        enabled: () => true,

        prepare: () => assert.fail(),

        read: async () => ({
            status: "pending"
        })
    });

    const result = await attach(
        fixture(),
        "read"
    );

    assert.equal(
        result.fiscalPreview.status,
        "pending"
    );
});

test("Venda de producao nao chama preparacao experimental", async () => {

    const sale = {

        ...fixture(),

        environment: "production"
    };

    const attach = createCashPreviewAttachment({

        enabled: () => true,

        prepare: () => assert.fail(),

        read: () => assert.fail()
    });

    assert.deepEqual(
        await attach(sale, "prepare"),
        sale
    );
});

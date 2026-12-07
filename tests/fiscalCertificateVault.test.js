const {
    test,
    before,
    after
} = require("node:test");

const assert = require("node:assert/strict");

const {
    randomBytes
} = require("node:crypto");

const {
    inspectCertificate,
    encryptCertificate,
    decryptCertificate
} = require("../utils/fiscalCertificateVault");

// =====================================
// DADOS EXCLUSIVAMENTE DE TESTE
// =====================================

const STORE_ID =
    "000000000000000000000001";

const OTHER_STORE_ID =
    "000000000000000000000002";

const ORIGINAL_KEY =
    process.env.FISCAL_CERTIFICATE_KEY;

const TEST_KEY =
    randomBytes(32).toString("base64");

// Conteúdo fictício para testar a
// criptografia, sem certificado real.

const PFX = Buffer.from(
    "conteudo-ficticio-certificado-de-teste"
);

const PASSWORD =
    "senha-exclusivamente-de-teste";

// =====================================
// PREPARAR AMBIENTE
// =====================================

before(() => {
    process.env.FISCAL_CERTIFICATE_KEY =
        TEST_KEY;
});

after(() => {
    if (ORIGINAL_KEY === undefined) {
        delete process.env.FISCAL_CERTIFICATE_KEY;
    } else {
        process.env.FISCAL_CERTIFICATE_KEY =
            ORIGINAL_KEY;
    }
});

function encrypt() {
    return encryptCertificate({
        storeId: STORE_ID,
        pfx: PFX,
        password: PASSWORD
    });
}

// =====================================
// TESTAR CRIPTOGRAFIA
// =====================================

test("Recuperar conteúdo criptografado", () => {
    const encrypted = encrypt();

    const result = decryptCertificate({
        storeId: STORE_ID,
        encrypted
    });

    assert.deepEqual(
        result.pfx,
        PFX
    );

    assert.equal(
        result.password,
        PASSWORD
    );

    result.pfx.fill(0);
});

test("Não armazenar arquivo e senha em texto puro", () => {
    const encrypted = encrypt();

    assert.equal(
        encrypted.ciphertext.includes(PFX),
        false
    );

    assert.equal(
        encrypted.ciphertext.includes(
            Buffer.from(PASSWORD)
        ),
        false
    );
});

// =====================================
// TESTAR VETORES ALEATÓRIOS
// =====================================

test("Gerar IV diferente a cada criptografia", () => {
    const first = encrypt();

    const second = encrypt();

    assert.notDeepEqual(
        first.iv,
        second.iv
    );

    assert.notDeepEqual(
        first.ciphertext,
        second.ciphertext
    );
});

// =====================================
// TESTAR ISOLAMENTO ENTRE UNIDADES
// =====================================

test("Impedir recuperação por outra unidade", () => {
    const encrypted = encrypt();

    assert.throws(
        () => decryptCertificate({
            storeId: OTHER_STORE_ID,
            encrypted
        }),

        /Não foi possível recuperar/
    );
});

// =====================================
// TESTAR ALTERAÇÃO DO CONTEÚDO
// =====================================

test("Rejeitar conteúdo criptografado adulterado", () => {
    const encrypted = encrypt();

    encrypted.ciphertext[0] ^= 1;

    assert.throws(
        () => decryptCertificate({
            storeId: STORE_ID,
            encrypted
        }),

        /Não foi possível recuperar/
    );
});

test("Rejeitar tag de autenticação adulterada", () => {
    const encrypted = encrypt();

    encrypted.authTag[0] ^= 1;

    assert.throws(
        () => decryptCertificate({
            storeId: STORE_ID,
            encrypted
        }),

        /Não foi possível recuperar/
    );
});

// =====================================
// TESTAR CHAVE INCORRETA
// =====================================

test("Rejeitar chave de criptografia incorreta", () => {
    const encrypted = encrypt();

    process.env.FISCAL_CERTIFICATE_KEY =
        randomBytes(32).toString("base64");

    try {
        assert.throws(
            () => decryptCertificate({
                storeId: STORE_ID,
                encrypted
            }),

            /Não foi possível recuperar/
        );

    } finally {
        process.env.FISCAL_CERTIFICATE_KEY =
            TEST_KEY;
    }
});

test("Bloquear operação sem chave configurada", () => {
    delete process.env.FISCAL_CERTIFICATE_KEY;

    try {
        assert.throws(
            () => encrypt(),

            /Chave de proteção fiscal não configurada/
        );

    } finally {
        process.env.FISCAL_CERTIFICATE_KEY =
            TEST_KEY;
    }
});

// =====================================
// TESTAR ARQUIVOS INVÁLIDOS
// =====================================

test("Rejeitar arquivo que não seja um certificado", () => {
    assert.throws(
        () => inspectCertificate(
            PFX,
            PASSWORD
        ),

        /Não foi possível abrir o certificado/
    );
});

test("Rejeitar arquivo superior ao limite", () => {
    assert.throws(
        () => encryptCertificate({
            storeId: STORE_ID,

            pfx: Buffer.alloc(
                65 * 1024
            ),

            password: PASSWORD
        }),

        /superior a 64 KB/
    );
});

test("Rejeitar senha vazia", () => {
    assert.throws(
        () => encryptCertificate({
            storeId: STORE_ID,
            pfx: PFX,
            password: ""
        }),

        /Senha do certificado inválida/
    );
});
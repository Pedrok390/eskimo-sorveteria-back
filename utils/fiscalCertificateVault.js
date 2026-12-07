const {
    randomBytes,
    createCipheriv,
    createDecipheriv
} = require("node:crypto");

const tls = require("node:tls");

// =====================================
// CONFIGURAÇÕES
// =====================================

const ALGORITHM = "aes-256-gcm";

const VERSION = 1;

const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const KEY_LENGTH = 32;

const MAX_PFX_SIZE = 64 * 1024;
const MAX_PASSWORD_SIZE = 256;

const MAX_PAYLOAD_SIZE =
    4 + MAX_PFX_SIZE + MAX_PASSWORD_SIZE;

// =====================================
// ERROS CONTROLADOS
// =====================================

function fail(message, statusCode = 400) {
    throw Object.assign(
        new Error(message),
        { statusCode }
    );
}

// =====================================
// CARREGAR CHAVE DE CRIPTOGRAFIA
// =====================================

function getMasterKey() {
    const encoded =
        process.env.FISCAL_CERTIFICATE_KEY;

    if (
        typeof encoded !== "string" ||
        !/^[A-Za-z0-9+/]{43}=$/.test(encoded)
    ) {
        fail(
            "Chave de proteção fiscal não configurada.",
            503
        );
    }

    const key = Buffer.from(
        encoded,
        "base64"
    );

    if (
        key.length !== KEY_LENGTH ||
        key.toString("base64") !== encoded
    ) {
        key.fill(0);

        fail(
            "Chave de proteção fiscal inválida.",
            503
        );
    }

    return key;
}

// =====================================
// VINCULAR CRIPTOGRAFIA À UNIDADE
// =====================================

function buildAssociatedData(storeId) {
    const id = String(storeId || "")
        .toLowerCase();

    if (!/^[a-f0-9]{24}$/.test(id)) {
        fail("Identificador da unidade inválido.");
    }

    return Buffer.from(
        `eskimo:fiscal:a1:homologation:v1:${id}`,
        "utf8"
    );
}

// =====================================
// VALIDAR ARQUIVO E SENHA
// =====================================

function validateInput(pfx, password) {
    if (
        !Buffer.isBuffer(pfx) ||
        pfx.length === 0 ||
        pfx.length > MAX_PFX_SIZE
    ) {
        fail(
            "Arquivo de certificado inválido ou superior a 64 KB."
        );
    }

    if (
        typeof password !== "string" ||
        password.length === 0 ||
        password.includes("\0") ||
        Buffer.byteLength(password, "utf8") >
            MAX_PASSWORD_SIZE
    ) {
        fail("Senha do certificado inválida.");
    }
}

// =====================================
// INSPECIONAR CERTIFICADO PKCS#12
// =====================================

function inspectCertificate(pfx, password) {
    validateInput(pfx, password);

    let socket;

    try {
        // O OpenSSL utilizado pelo Node.js
        // verifica se o arquivo pode ser aberto
        // com a senha fornecida.

        const context = tls.createSecureContext({
            pfx,
            passphrase: password,
            minVersion: "TLSv1.2"
        });

        // Consultar o certificado local.
        // Nenhuma conexão de rede é realizada.

        socket = new tls.TLSSocket(
            undefined,

            {
                secureContext: context,
                isServer: true
            }
        );

        const certificate =
            socket.getX509Certificate();

        if (!certificate) {
            fail(
                "Certificado não localizado no arquivo."
            );
        }

        const validFrom = new Date(
            certificate.validFrom
        );

        const validTo = new Date(
            certificate.validTo
        );

        if (
            !Number.isFinite(validFrom.getTime()) ||
            !Number.isFinite(validTo.getTime()) ||
            validFrom >= validTo
        ) {
            fail("Período de validade inválido.");
        }

        const now = Date.now();

        if (now < validFrom.getTime()) {
            fail(
                "O certificado ainda não está válido."
            );
        }

        if (now >= validTo.getTime()) {
            fail("O certificado está vencido.");
        }

        // Nesta primeira versão, trabalhar
        // somente com certificados finais RSA.

        const publicKey =
            certificate.publicKey;

        if (
            certificate.ca ||
            publicKey.asymmetricKeyType !== "rsa" ||
            (
                publicKey.asymmetricKeyDetails
                    ?.modulusLength || 0
            ) < 2048
        ) {
            fail(
                "Tipo de certificado não suportado."
            );
        }

        return {
            subject: certificate.subject,

            issuer: certificate.issuer,

            serialNumber:
                certificate.serialNumber,

            fingerprint256:
                certificate.fingerprint256,

            validFrom,

            validTo
        };

    } catch (error) {

        if (error.statusCode) {
            throw error;
        }

        // Não retornar detalhes internos do
        // OpenSSL, o arquivo ou a senha.

        fail(
            "Não foi possível abrir o certificado. " +
            "Verifique o arquivo e a senha."
        );

    } finally {

        if (socket) {
            socket.destroy();
        }
    }
}

// =====================================
// CRIPTOGRAFAR CERTIFICADO E SENHA
// =====================================

function encryptCertificate({
    storeId,
    pfx,
    password
}) {
    validateInput(pfx, password);

    const aad = buildAssociatedData(storeId);

    const key = getMasterKey();

    let passwordBuffer;
    let plaintext;

    try {
        passwordBuffer = Buffer.from(
            password,
            "utf8"
        );

        // Estrutura binária:
        //
        // 4 bytes: tamanho do PFX
        // N bytes: conteúdo do PFX
        // restante: senha em UTF-8

        plaintext = Buffer.alloc(
            4 +
            pfx.length +
            passwordBuffer.length
        );

        plaintext.writeUInt32BE(
            pfx.length,
            0
        );

        pfx.copy(plaintext, 4);

        passwordBuffer.copy(
            plaintext,
            4 + pfx.length
        );

        const iv = randomBytes(IV_LENGTH);

        const cipher = createCipheriv(
            ALGORITHM,
            key,
            iv,

            {
                authTagLength: AUTH_TAG_LENGTH
            }
        );

        cipher.setAAD(aad);

        const ciphertext = Buffer.concat([
            cipher.update(plaintext),
            cipher.final()
        ]);

        return {
            version: VERSION,

            algorithm: ALGORITHM,

            iv,

            authTag: cipher.getAuthTag(),

            ciphertext
        };

    } finally {
        key.fill(0);

        passwordBuffer?.fill(0);
        plaintext?.fill(0);
    }
}

// =====================================
// DESCRIPTOGRAFAR CERTIFICADO
// =====================================

function decryptCertificate({
    storeId,
    encrypted
}) {
    const aad =
        buildAssociatedData(storeId);

    if (
        encrypted?.version !== VERSION ||
        encrypted.algorithm !== ALGORITHM ||
        !Buffer.isBuffer(encrypted.iv) ||
        encrypted.iv.length !== IV_LENGTH ||
        !Buffer.isBuffer(encrypted.authTag) ||
        encrypted.authTag.length !== AUTH_TAG_LENGTH ||
        !Buffer.isBuffer(encrypted.ciphertext) ||
        encrypted.ciphertext.length < 6 ||
        encrypted.ciphertext.length > MAX_PAYLOAD_SIZE
    ) {
        fail(
            "Registro de certificado inválido.",
            503
        );
    }

    const key = getMasterKey();

    let firstChunk;
    let finalChunk;
    let plaintext;
    let pfx;

    try {
        const decipher = createDecipheriv(
            ALGORITHM,
            key,
            encrypted.iv,

            {
                authTagLength: AUTH_TAG_LENGTH
            }
        );

        decipher.setAAD(aad);

        decipher.setAuthTag(
            encrypted.authTag
        );

        firstChunk = decipher.update(
            encrypted.ciphertext
        );

        // A autenticação precisa ser concluída
        // antes de utilizar o conteúdo.

        finalChunk = decipher.final();

        plaintext = Buffer.concat([
            firstChunk,
            finalChunk
        ]);

        const pfxLength =
            plaintext.readUInt32BE(0);

        const passwordLength =
            plaintext.length - 4 - pfxLength;

        if (
            pfxLength < 1 ||
            pfxLength > MAX_PFX_SIZE ||
            passwordLength < 1 ||
            passwordLength > MAX_PASSWORD_SIZE
        ) {
            fail("Conteúdo criptografado inválido.");
        }

        pfx = Buffer.from(
            plaintext.subarray(
                4,
                4 + pfxLength
            )
        );

        const password = plaintext
            .subarray(4 + pfxLength)
            .toString("utf8");

        validateInput(pfx, password);

        return {
            pfx,
            password
        };

    } catch {

        pfx?.fill(0);

        fail(
            "Não foi possível recuperar o certificado " +
            "com segurança.",
            503
        );

    } finally {

        key.fill(0);

        firstChunk?.fill(0);
        finalChunk?.fill(0);
        plaintext?.fill(0);
    }
}

// =====================================
// PREPARAR CERTIFICADO PARA CADASTRO
// =====================================

function prepareCertificate({
    storeId,
    pfx,
    password
}) {
    const metadata = inspectCertificate(
        pfx,
        password
    );

    const encrypted = encryptCertificate({
        storeId,
        pfx,
        password
    });

    return {
        metadata,

        encrypted,

        certificateType: "A1",

        environment: "homologation",

        status: "pending_verification"
    };
}

// =====================================
// EXPORTAR FUNÇÕES
// =====================================

module.exports = {
    inspectCertificate,
    encryptCertificate,
    decryptCertificate,
    prepareCertificate
};
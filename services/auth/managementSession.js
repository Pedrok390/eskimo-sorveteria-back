
"use strict";

const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");

const TEMPORARY_PASSWORD_TTL_MS =
    24 * 60 * 60 * 1000;

const CHANGE_TOKEN_TTL_SECONDS = 600;

function authVersion(user) {

    const version = user?.authVersion ?? 0;

    if (

        !Number.isSafeInteger(version) ||

        version < 0

    ) {

        return null;
    }

    return version;
}

function isStaffRole(role) {

    return ["owner", "employee"].includes(role);
}

function normalizeEmail(value) {

    if (typeof value !== "string") {

        return null;
    }

    const email = value.trim().toLowerCase();

    if (

        email.length > 254 ||

        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)

    ) {

        return null;
    }

    return email;
}

function validNewPassword(password) {

    return typeof password === "string" &&

        password.length >= 12 &&

        Buffer.byteLength(password, "utf8") <= 72 &&

        password.trim().length >= 12;
}

function generateTemporaryPassword() {
    return String(
        crypto.randomInt(0, 1000000)
    ).padStart(6, "0");
}

function temporaryPasswordMaterial(code) {
    if (
        typeof code !== "string" ||
        !/^\d{6}$/.test(code) ||
        !process.env.JWT_SECRET
    ) {
        throw new Error("TEMPORARY_PASSWORD_INVALID");
    }

    return crypto.createHmac(
        "sha256",
        process.env.JWT_SECRET
    ).update(
        "management-temporary-password-v1:" + code
    ).digest("hex");
}

async function hashTemporaryPassword(code) {
    const bcrypt = require("bcryptjs");

    return bcrypt.hash(
        temporaryPasswordMaterial(code),
        12
    );
}

async function matchesTemporaryPassword(code, user) {
    const bcrypt = require("bcryptjs");

    if (
        user.temporaryPasswordFormat === "recovery_verified"
    ) {

        return false;
    }

    if (user.temporaryPasswordFormat === "numeric_v1") {
        if (
            typeof code !== "string" ||
            !/^\d{6}$/.test(code)
        ) {
            return false;
        }

        return bcrypt.compare(
            temporaryPasswordMaterial(code),
            user.password
        );
    }

    // Compatibilidade com convites anteriores.
    return bcrypt.compare(code, user.password);
}

function versionQuery(field, version) {
    return version === 0
        ? {
            $or: [
                { [field]: 0 },
                { [field]: { $exists: false } }
            ]
        }
        : { [field]: version };
}

function temporaryPasswordValid(user, now = Date.now()) {

    const expiresAt =
        new Date(user?.temporaryPasswordExpiresAt || 0)
            .getTime();

    return user?.mustChangePassword === true &&

        Number.isFinite(expiresAt) &&

        expiresAt > now;
}

function sessionAllowed(user, payload, purpose = "management") {

    if (

        !user ||

        user.active !== true ||

        !payload ||

        !isStaffRole(user.role) ||

        user.role !== payload.role ||

        String(user._id) !== String(payload._id) ||

        !Number.isFinite(payload.exp) ||

        payload.exp * 1000 <= Date.now()

    ) {

        return false;
    }

    const version = authVersion(user);

    if (

        version === null ||

        (payload.authVersion ?? 0) !== version

    ) {

        return false;
    }

    if (purpose === "password_change") {

        return payload.type === "management_password_change" &&

            temporaryPasswordValid(user);
    }

    if (purpose !== "management") {

        return false;
    }

    return (

        payload.type === "management" ||

        (payload.type === undefined && version === 0)

    ) && user.mustChangePassword !== true;
}

function issueSession(user) {

    if (

        user?.active !== true ||

        !isStaffRole(user.role) ||

        authVersion(user) === null

    ) {

        throw new Error("MANAGEMENT_ACCESS_DENIED");
    }

    const restricted =
        user.mustChangePassword === true;

    if (

        restricted &&

        !temporaryPasswordValid(user)

    ) {

        throw new Error("TEMPORARY_PASSWORD_EXPIRED");
    }

    const expiresIn = restricted

        ? Math.min(

            CHANGE_TOKEN_TTL_SECONDS,

            Math.ceil(

                (

                    new Date(
                        user.temporaryPasswordExpiresAt
                    ).getTime() - Date.now()

                ) / 1000
            )
        )

        : 7 * 24 * 60 * 60;

    const token = jwt.sign({

        _id: String(user._id),

        role: user.role,

        authVersion: authVersion(user),

        type: restricted

            ? "management_password_change"

            : "management"

    }, process.env.JWT_SECRET, {

        expiresIn,

        algorithm: "HS256"
    });

    return {

        token,

        mustChangePassword: restricted
    };
}

function readToken(authorization) {

    if (

        typeof authorization !== "string" ||

        !authorization.startsWith("Bearer ") ||

        authorization.length > 8192

    ) {

        throw new Error("INVALID_TOKEN");
    }

    return jwt.verify(

        authorization.slice(7),

        process.env.JWT_SECRET,

        { algorithms: ["HS256"] }
    );
}

function serializeUser(user) {

    return {

        _id: String(user._id),

        name: user.name,

        email: user.email,

        role: user.role,

        store: user.store
            ? String(user.store)
            : null,

        active: user.active === true,

        invitationStatus:
            user.invitationStatus || "not_required",

        temporaryPasswordExpired:

            user.mustChangePassword === true &&
            user.invitationStatus === "sent" &&
            user.temporaryPasswordExpiresAt !== undefined &&
            !temporaryPasswordValid(user),

        temporaryPasswordBlocked:

            user.mustChangePassword === true &&
            (user.temporaryPasswordAttempts ?? 0) >= 5,

        mustChangePassword:
            user.mustChangePassword === true,

        createdAt: user.createdAt,

        updatedAt: user.updatedAt
    };
}

function socketSessionAllowed(user, session) {

    if (!user || !session) return false;

    const allowed = sessionAllowed(user, {

        _id: session.userId,

        role: session.role,

        type: "management",

        authVersion: session.authVersion ?? 0,

        exp: session.tokenExpiresAt / 1000
    });

    if (!allowed) return false;

    if (user.role === "employee") {

        return Boolean(user.store) &&

            Array.isArray(session.storeIds) &&

            session.storeIds.length === 1 &&

            session.storeIds[0] === String(user.store);
    }

    return true;
}

module.exports = {

    socketSessionAllowed,

    TEMPORARY_PASSWORD_TTL_MS,

    normalizeEmail,

    validNewPassword,

    generateTemporaryPassword,
    hashTemporaryPassword,
    matchesTemporaryPassword,
    versionQuery,
    temporaryPasswordValid,

    sessionAllowed,

    issueSession,

    readToken,

    serializeUser
};

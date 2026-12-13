const { getAllowedOrigins } = require("../config/environment");

const { Server } = require("socket.io");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");

const {

    sessionAllowed,

    socketSessionAllowed

} = require("../services/auth/managementSession");

const User = require("../models/users");
const Store = require("../models/stores");

const SESSION_LEASE_MS = 5 * 60 * 1000;
const RETRY_INTERVAL_MS = 5000;

const CACHE_COLLECTIONS = {
    products: "catalog",
    storeproducts: "catalog",
    promotions: "catalog",
    categories: "catalog",
    storecategories: "catalog",
    categorysettings: "catalog",
    storecategorysettings: "catalog",
    paymentterminals: "terminals",
    stores: "storeSettings",
    cashregistersettings: "registerSettings"
};

const WATCHED_COLLECTIONS = [

    User.collection.name,
    "orders",
    "deliveries",
    "cashsessions",
    ...Object.keys(CACHE_COLLECTIONS)
];

function storeRoom(storeId) {
    return `store:${storeId}`;
}

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function authError(message, code) {
    const error = new Error(message);
    error.data = { code };

    return error;
}

// =====================================
// AUTENTICAÇÃO
// =====================================

async function authenticateSocket(socket, next) {
    const token = socket.handshake.auth?.token;

    if (
        typeof token !== "string" ||
        !token ||
        token.length > 8192
    ) {
        return next(
            authError("Autorização necessária", "AUTH_DENIED")
        );
    }

    let payload;

    try {
        payload = jwt.verify(

            token,

            process.env.JWT_SECRET,

            { algorithms: ["HS256"] }
        );

        if (
            (
                payload.type !== undefined &&
                payload.type !== "management"
            ) ||
            !["owner", "employee"].includes(payload.role) ||
            !mongoose.isValidObjectId(payload._id) ||
            !Number.isFinite(payload.exp)
        ) {
            return next(
                authError("Usuário sem permissão", "AUTH_DENIED")
            );
        }

    } catch {
        return next(
            authError("Token inválido ou expirado", "AUTH_DENIED")
        );
    }

    try {
        const user = await User.findOne({
            _id: payload._id,
            active: true
        })
            .select("_id role store active mustChangePassword +authVersion")
            .lean();

        if (
            !sessionAllowed(user, payload)
        ) {
            return next(
                authError("Acesso não autorizado", "AUTH_DENIED")
            );
        }

        let stores = [];

        if (user.role === "owner") {
            stores = await Store.find({
                active: true,
                owners: user._id
            })
                .select("_id")
                .lean();

        } else if (user.store) {
            stores = await Store.find({
                _id: user.store,
                active: true
            })
                .select("_id")
                .lean();
        }

        if (!stores.length) {
            return next(
                authError(
                    "Nenhuma unidade autorizada",
                    "AUTH_DENIED"
                )
            );
        }

        if (payload.exp * 1000 <= Date.now()) {
            return next(
                authError("Token expirado", "AUTH_DENIED")
            );
        }

        socket.data.userId = String(user._id);
        socket.data.role = user.role;

        socket.data.authVersion =
            payload.authVersion ?? 0;

        socket.data.storeIds = stores.map(
            store => String(store._id)
        );

        socket.data.tokenExpiresAt = payload.exp * 1000;

        return next();

    } catch (error) {
        console.error(
            "[Realtime] Falha de autenticação:",
            error.message
        );

        return next(
            authError(
                "Serviço temporariamente indisponível",
                "TEMPORARY_ERROR"
            )
        );
    }
}

// =====================================
// SERVIDOR SOCKET.IO
// =====================================

function attachManagementRealtime(httpServer) {
    const allowedOrigins = getAllowedOrigins("management");

    const io = new Server(httpServer, {
        transports: ["websocket"],

        cors: {
            origin: allowedOrigins
        },

        allowRequest: (req, callback) => {
            const origin = req.headers.origin;

            callback(
                null,
                !origin || allowedOrigins.includes(origin)
            );
        },

        pingInterval: 25000,
        pingTimeout: 20000,

        maxHttpBufferSize: 16384,
        serveClient: false
    });

    const management = io.of("/management");

    management.use(authenticateSocket);

    let stream = null;
    let streamReady = false;
    let stopped = false;

    // =====================================
    // DISPONIBILIDADE DO MONITOR
    // =====================================

    function setStreamReady(ready) {
        if (streamReady === ready) return;

        streamReady = ready;

        management.emit("realtime:status", {
            ready: streamReady
        });

        console.log(
            `[Realtime] Change Stream: ${
                ready ? "ativo" : "indisponível"
            }`
        );
    }

    // =====================================
    // CONEXÕES AUTORIZADAS
    // =====================================

    management.on("connection", async socket => {
        try {
            await socket.join(
                socket.data.storeIds.map(storeRoom)
            );

            if (!socket.connected) return;

            const lease = Math.min(
                SESSION_LEASE_MS,
                socket.data.tokenExpiresAt - Date.now()
            );

            if (lease <= 0) {
                socket.disconnect();
                return;
            }

            const leaseTimer = setTimeout(() => {
                socket.disconnect();
            }, lease);

            socket.once("disconnect", () => {
                clearTimeout(leaseTimer);
            });

            socket.emit("realtime:status", {
                ready: streamReady
            });

            console.log(
                "[Realtime] Management conectado:",
                socket.id
            );

        } catch (error) {
            console.error(
                "[Realtime] Falha ao configurar conexão:",
                error.message
            );

            socket.disconnect();
        }
    });

    // =====================================
    // PUBLICAR INVALIDAÇÃO DE CACHE
    // =====================================

    function publishCacheChange(change) {
        const collection = change.ns?.coll;
        const kind = CACHE_COLLECTIONS[collection];

        if (!kind) return false;

        const document = change.fullDocument;

        const rawStoreId = collection === "stores"
            ? document?._id
            : document?.store;

        const storeId = rawStoreId &&
            mongoose.isValidObjectId(rawStoreId)
                ? String(rawStoreId)
                : null;

        const event = {
            resource: "cache",
            kind
        };

        if (storeId) {
            management.to(storeRoom(storeId)).emit(
                "realtime:invalidate",
                {
                    ...event,
                    storeId
                }
            );

        } else {
            // Produtos compartilhados e configurações sem
            // referência direta à loja recebem invalidação
            // genérica, sem transmitir documentos ou IDs
            // de outras unidades.

            management.emit(
                "realtime:invalidate",
                event
            );
        }

        return true;
    }

    // =====================================
    // DISTRIBUIR EVENTOS
    // =====================================

    function publishChange(change) {

        // Alteracoes de usuarios nunca sao
        // distribuidas como eventos de loja.

        if (change.ns?.coll === User.collection.name) {

            const userId =
                change.documentKey?._id ||
                change.fullDocument?._id;

            if (!userId) return;

            for (const socket of management.sockets.values()) {

                if (
                    socket.data.userId === String(userId) &&

                    !socketSessionAllowed(
                        change.fullDocument,
                        socket.data
                    )
                ) {

                    socket.disconnect();
                }
            }

            return;
        }

        if (publishCacheChange(change)) {
            return;
        }

        const collection = change.ns?.coll;
        const document = change.fullDocument;

        if (!document?.store) {
            management.emit("realtime:invalidate", {
                resource: "resync"
            });

            return;
        }

        const storeId = String(document.store);

        if (!mongoose.isValidObjectId(storeId)) {
            return;
        }

        const room = management.to(storeRoom(storeId));

        if (
            collection === "orders" &&
            document.channel === "online"
        ) {
            room.emit("realtime:invalidate", {
                resource: "orders",
                storeId
            });

            return;
        }

        if (collection === "deliveries") {
            room.emit("realtime:invalidate", {
                resource: "orders",
                storeId
            });

            return;
        }

        if (
            collection === "cashsessions" &&
            document.cashRegister
        ) {
            room.emit("realtime:invalidate", {
                resource: "cash",
                storeId,
                cashRegisterId: String(document.cashRegister)
            });
        }
    }

    // =====================================
    // CHANGE STREAM COMPARTILHADO
    // =====================================

    async function watchDatabase() {
        while (!stopped) {
            if (mongoose.connection.readyState !== 1) {
                setStreamReady(false);
                await delay(RETRY_INTERVAL_MS);
                continue;
            }

            let currentStream;

            try {
                currentStream = mongoose.connection.db.watch(
                    [
                        {
                            $match: {
                                "ns.coll": {
                                    $in: WATCHED_COLLECTIONS
                                },

                                operationType: {
                                    $in: [
                                        "insert",
                                        "update",
                                        "replace",
                                        "delete"
                                    ]
                                }
                            }
                        },
                        {
                            $project: {
                                _id: 1,
                                ns: 1,
                                operationType: 1,

                                "fullDocument._id": 1,
                                "fullDocument.store": 1,
                                "fullDocument.channel": 1,
                                "fullDocument.cashRegister": 1,

                                "fullDocument.active": 1,

                                "fullDocument.role": 1,

                                "fullDocument.authVersion": 1,

                                "fullDocument.mustChangePassword": 1,

                                "documentKey._id": 1
                            }
                        }
                    ],
                    {
                        fullDocument: "updateLookup",
                        maxAwaitTimeMS: 10000
                    }
                );

                stream = currentStream;

                while (!stopped && !currentStream.closed) {
                    const change = await currentStream.tryNext();

                    if (stopped) break;

                    setStreamReady(true);

                    if (change) {
                        publishChange(change);
                    }
                }

            } catch (error) {
                if (!stopped) {
                    console.error(
                        "[Realtime] Falha no Change Stream:",
                        error.message
                    );
                }

            } finally {
                setStreamReady(false);

                if (currentStream) {
                    await currentStream.close().catch(() => {});
                }

                stream = null;
            }

            if (!stopped) {
                await delay(RETRY_INTERVAL_MS);
            }
        }
    }

    watchDatabase().catch(error => {
        setStreamReady(false);

        console.error(
            "[Realtime] Erro no monitor:",
            error.message
        );
    });

    httpServer.once("close", () => {
        stopped = true;
        setStreamReady(false);

        stream?.close().catch(() => {});
    });

    console.log("[Realtime] Socket.IO inicializado");

    return io;
}

module.exports = attachManagementRealtime;
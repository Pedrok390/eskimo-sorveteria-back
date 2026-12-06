
const {
    performance,
    monitorEventLoopDelay
} = require("node:perf_hooks");

// =====================================
// CONFIGURAÇÕES
// =====================================

const REPORT_INTERVAL = 60000;

const MAX_ROUTE_ENTRIES = 200;

const MAX_REPORTED_ROUTES = 10;

const LATENCY_BUCKETS = [
    5,
    10,
    25,
    50,
    100,
    200,
    500,
    1000,
    2000,
    5000,
    10000,
    Infinity
];

// Utilizar grupos conhecidos, evitando armazenar
// IDs de produtos, pedidos, clientes ou caixas.

const ROUTE_GROUPS = [
    "/cash/registers",
    "/checkout/pix",
    "/checkout/v2",
    "/webhooks/mercadopago",
    "/payment-terminals",
    "/stock-movements",
    "/store-products",
    "/store-categories",
    "/categories",
    "/promotions",
    "/products",
    "/orders",
    "/users",
    "/clients",
    "/stores",
    "/cart",
    "/cash",
    "/delivery",
    "/pdv"
];

const ALLOWED_METHODS = new Set([
    "GET",
    "POST",
    "PUT",
    "PATCH",
    "DELETE",
    "HEAD",
    "OPTIONS"
]);

// =====================================
// FUNÇÕES AUXILIARES
// =====================================

function round(value, decimals = 2) {
    const multiplier = 10 ** decimals;

    return Math.round(
        value * multiplier
    ) / multiplier;
}

function bytesToMB(value) {
    return round(value / 1024 / 1024);
}

// =====================================
// IDENTIFICAR ROTA
// =====================================

function getRouteKey(req) {
    const method = ALLOWED_METHODS.has(req.method)
        ? req.method
        : "OTHER";

    const pathname = String(
        req.originalUrl || req.url || "/"
    ).split("?")[0];

    const group = ROUTE_GROUPS.find(prefix =>
        pathname === prefix ||
        pathname.startsWith(`${prefix}/`)
    );

    if (pathname === "/") {
        return `${method} /`;
    }

    // req.route.path contém o padrão declarado
    // pelo Express, e não o ID real da requisição.

    const template = typeof req.route?.path === "string"
        ? req.route.path.slice(0, 200)
        : null;

    if (!group) {
        return `${method} OTHER`;
    }

    if (!template) {
        return `${method} ${group} [sem rota]`;
    }

    return `${method} ${group} :: ${template}`;
}

// =====================================
// CRIAR ESTATÍSTICAS
// =====================================

function createStats() {
    return {
        completed: 0,
        aborted: 0,

        success: 0,
        redirects: 0,
        clientErrors: 0,
        serverErrors: 0,

        totalDuration: 0,
        maxDuration: 0,

        slowRequests: 0,

        histogram: LATENCY_BUCKETS.map(() => 0)
    };
}

// =====================================
// REGISTRAR REQUISIÇÃO
// =====================================

function recordRequest(stats, {
    duration,
    statusCode,
    aborted
}) {
    if (aborted) {
        stats.aborted++;
        return;
    }

    stats.completed++;

    stats.totalDuration += duration;

    stats.maxDuration = Math.max(
        stats.maxDuration,
        duration
    );

    if (statusCode >= 500) {
        stats.serverErrors++;

    } else if (statusCode >= 400) {
        stats.clientErrors++;

    } else if (statusCode >= 300) {
        stats.redirects++;

    } else if (statusCode >= 200) {
        stats.success++;
    }

    if (duration >= 1000) {
        stats.slowRequests++;
    }

    const bucketIndex = LATENCY_BUCKETS.findIndex(
        limit => duration <= limit
    );

    if (bucketIndex !== -1) {
        stats.histogram[bucketIndex]++;
    }
}

// =====================================
// CALCULAR PERCENTIL
// =====================================

function calculatePercentile(stats, percentile) {
    if (!stats.completed) {
        return null;
    }

    const target = Math.ceil(
        stats.completed * percentile
    );

    let accumulated = 0;

    for (
        let index = 0;
        index < LATENCY_BUCKETS.length;
        index++
    ) {
        accumulated += stats.histogram[index];

        if (accumulated >= target) {
            const limit = LATENCY_BUCKETS[index];

            return Number.isFinite(limit)
                ? limit
                : ">10000";
        }
    }

    return null;
}

// =====================================
// SERIALIZAR ESTATÍSTICAS
// =====================================

function serializeStats(stats) {
    return {
        requests: stats.completed,

        aborted: stats.aborted,

        status2xx: stats.success,
        status3xx: stats.redirects,
        status4xx: stats.clientErrors,
        status5xx: stats.serverErrors,

        averageMs: stats.completed
            ? round(
                stats.totalDuration /
                stats.completed
            )
            : null,

        p95UpperBoundMs:
            calculatePercentile(stats, 0.95),

        maxMs: stats.completed
            ? round(stats.maxDuration)
            : null,

        slowRequests: stats.slowRequests,

        errorRatePercent: stats.completed
            ? round(
                (
                    stats.clientErrors +
                    stats.serverErrors
                ) /
                stats.completed * 100
            )
            : 0
    };
}

// =====================================
// INSTALAR MONITOR
// =====================================

function installPerformanceMonitor(app) {
    const enabled =
        process.env.PERFORMANCE_MONITOR === "true";

    if (!enabled) {
        return null;
    }

    let startedAt = performance.now();

    let previousCpu = process.cpuUsage();

    let total = createStats();

    let routes = new Map();

    let activeRequests = 0;
    let peakActiveRequests = 0;

    let startedRequests = 0;

    const eventLoop = monitorEventLoopDelay({
        resolution: 20
    });

    eventLoop.enable();

    // =====================================
    // LIMITAR QUANTIDADE DE ROTAS
    // =====================================

    function getRouteStats(key) {
        if (routes.has(key)) {
            return routes.get(key);
        }

        const normalizedKey =
            routes.size >= MAX_ROUTE_ENTRIES - 1
                ? "OTHER"
                : key;

        if (!routes.has(normalizedKey)) {
            routes.set(
                normalizedKey,
                createStats()
            );
        }

        return routes.get(normalizedKey);
    }

    // =====================================
    // MIDDLEWARE HTTP
    // =====================================

    app.use((req, res, next) => {
        const start = performance.now();

        let recorded = false;

        startedRequests++;
        activeRequests++;

        peakActiveRequests = Math.max(
            peakActiveRequests,
            activeRequests
        );

        function complete(aborted) {
            // O evento close também pode acontecer
            // depois de finish. Evitar contagem dupla.

            if (recorded) return;

            recorded = true;

            activeRequests = Math.max(
                0,
                activeRequests - 1
            );

            const duration = performance.now() - start;

            const statusCode = res.statusCode;

            const routeKey = getRouteKey(req);

            const result = {
                duration,
                statusCode,
                aborted
            };

            recordRequest(total, result);

            recordRequest(
                getRouteStats(routeKey),
                result
            );
        }

        res.once("finish", () => {
            complete(false);
        });

        res.once("close", () => {
            if (!res.writableFinished) {
                complete(true);
            }
        });

        next();
    });

    // =====================================
    // GERAR RELATÓRIO
    // =====================================

    function generateReport() {
        const now = performance.now();

        const elapsedMs = now - startedAt;

        const currentCpu = process.cpuUsage();

        const cpuMicroseconds =
            currentCpu.user -
            previousCpu.user +
            currentCpu.system -
            previousCpu.system;

        const cpuPercent =
            cpuMicroseconds /
            (elapsedMs * 1000) *
            100;

        const memory = process.memoryUsage();

        const stats = serializeStats(total);

        const routeList = [...routes.entries()]
            .map(([route, value]) => ({
                route,
                ...serializeStats(value)
            }));

        const busiestRoutes = [...routeList]
            .sort((a, b) =>
                (b.requests + b.aborted) -
                (a.requests + a.aborted)
            )
            .slice(0, MAX_REPORTED_ROUTES);

        const slowestRoutes = [...routeList]
            .filter(item => item.requests > 0)
            .sort((a, b) =>
                b.averageMs - a.averageMs
            )
            .slice(0, 5);

        const report = {
            timestamp: new Date().toISOString(),

            intervalSeconds: round(
                elapsedMs / 1000
            ),

            uptimeSeconds: round(
                process.uptime()
            ),

            requests: {
                started: startedRequests,

                ...stats,

                perMinute: round(
                    stats.requests /
                    elapsedMs *
                    60000
                ),

                active: activeRequests,

                peakActive: peakActiveRequests
            },

            resources: {
                cpuPercent: round(cpuPercent),

                rssMB: bytesToMB(
                    memory.rss
                ),

                heapUsedMB: bytesToMB(
                    memory.heapUsed
                ),

                heapTotalMB: bytesToMB(
                    memory.heapTotal
                ),

                externalMB: bytesToMB(
                    memory.external
                ),

                eventLoopP95Ms: eventLoop.count
                    ? round(
                        eventLoop.percentile(95) /
                        1000000
                    )
                    : null
            },

            busiestRoutes,

            slowestRoutes
        };

        // Reiniciar somente as estatísticas
        // do intervalo. Requisições que ainda
        // estão em execução permanecem ativas.

        total = createStats();

        routes = new Map();

        startedRequests = 0;

        peakActiveRequests = activeRequests;

        startedAt = now;

        previousCpu = currentCpu;

        eventLoop.reset();

        return report;
    }

    // =====================================
    // EXIBIR RELATÓRIO NO TERMINAL
    // =====================================

    function printReport(report) {
        const { requests, resources } = report;

        console.log(
            "\n====================================="
        );

        console.log(
            "ESKIMO - DESEMPENHO DO BACKEND"
        );

        console.log(
            "====================================="
        );

        console.log(
            "Horario:",
            new Date(report.timestamp)
                .toLocaleString("pt-BR", {
                    timeZone: "America/Sao_Paulo"
                })
        );

        console.log(
            "Intervalo:",
            `${report.intervalSeconds}s`
        );

        console.log(
            "Requisicoes iniciadas:",
            requests.started
        );

        console.log(
            "Requisicoes concluidas:",
            requests.requests
        );

        console.log(
            "Requisicoes por minuto:",
            requests.perMinute
        );

        console.log(
            "Requisicoes interrompidas:",
            requests.aborted
        );

        console.log(
            "Tempo medio:",
            requests.averageMs === null
                ? "-"
                : `${requests.averageMs}ms`
        );

        console.log(
            "P95 aproximado:",
            requests.p95UpperBoundMs === null
                ? "-"
                : `${requests.p95UpperBoundMs}ms`
        );

        console.log(
            "Maior tempo de resposta:",
            requests.maxMs === null
                ? "-"
                : `${requests.maxMs}ms`
        );

        console.log(
            "Requisicoes acima de 1 segundo:",
            requests.slowRequests
        );

        console.log(
            "Erros 4xx:",
            requests.status4xx
        );

        console.log(
            "Erros 5xx:",
            requests.status5xx
        );

        console.log(
            "Taxa de erros:",
            `${requests.errorRatePercent}%`
        );

        console.log(
            "Requisicoes simultaneas:",
            requests.active
        );

        console.log(
            "Pico de simultaneidade:",
            requests.peakActive
        );

        console.log(
            "CPU:",
            `${resources.cpuPercent}%`
        );

        console.log(
            "Memoria RAM (RSS):",
            `${resources.rssMB} MB`
        );

        console.log(
            "Memoria heap:",
            `${resources.heapUsedMB} MB`
        );

        console.log(
            "Event loop P95:",
            resources.eventLoopP95Ms === null
                ? "-"
                : `${resources.eventLoopP95Ms}ms`
        );

        if (report.busiestRoutes.length) {
            console.log("\nROTAS MAIS CONSULTADAS");

            console.table(
                report.busiestRoutes.map(item => ({
                    rota: item.route,

                    req: item.requests,

                    canceladas: item.aborted,

                    mediaMs: item.averageMs,

                    p95Ms: item.p95UpperBoundMs,

                    maxMs: item.maxMs,

                    erros4xx: item.status4xx,

                    erros5xx: item.status5xx
                }))
            );
        }

        if (report.slowestRoutes.length) {
            console.log("\nROTAS MAIS LENTAS");

            console.table(
                report.slowestRoutes.map(item => ({
                    rota: item.route,

                    req: item.requests,

                    mediaMs: item.averageMs,

                    maxMs: item.maxMs
                }))
            );
        }

        console.log(
            "=====================================\n"
        );
    }

    // =====================================
    // INICIAR MONITORAMENTO
    // =====================================

    const timer = setInterval(() => {
        try {
            const report = generateReport();

            printReport(report);

        } catch (error) {
            console.error(
                "[Performance] Falha ao gerar relatorio:",
                error.message
            );
        }
    }, REPORT_INTERVAL);

    // O timer não impede que o processo
    // Node.js seja encerrado normalmente.

    timer.unref();

    console.log(
        "[Performance] Monitoramento ativo."
    );

    console.log(
        "[Performance] Relatorios a cada 60 segundos."
    );

    return {
        stop() {
            clearInterval(timer);
            eventLoop.disable();
        }
    };
}

module.exports = installPerformanceMonitor;

/* ServerGateWay.js
 *
 * High-concurrency WebSocket gateway (uWebSockets.js preferred, ws fallback),
 * plus an HTTP server that serves the no-build terminal from /public.
 *
 * Key production-style behavior:
 * - Tick source can be Redis Pub/Sub, but client broadcast is throttled (flush) to 100ms
 * - Latest per-symbol price is buffered in-memory; only the latest snapshot is sent per flush
 * - Symbols include XAUUSD with correct contract size assumptions on the frontend
 *
 * Env:
 * - PORT=3001
 * - REDIS_URL=redis://localhost:6379
 * - PRICE_TICK_MS=50            (simulator generation interval)
 * - BROADCAST_FLUSH_MS=100      (client flush interval)
 * - USE_UWS=1|0
 */

let uWS = null;
try {
  uWS = require("uWebSockets.js");
} catch {
  uWS = null;
}

const http = require("http");
const { WebSocketServer } = require("ws");
const fs = require("fs");
const path = require("path");

let createClient = null;
try {
  ({ createClient } = require("redis"));
} catch {
  createClient = null;
}

const PORT = Number.parseInt(process.env.PORT || "3001", 10);
const REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379";
const PRICE_TICK_MS = Number.parseInt(process.env.PRICE_TICK_MS || "50", 10);
const BROADCAST_FLUSH_MS = Number.parseInt(process.env.BROADCAST_FLUSH_MS || "100", 10);
const USE_UWS = (process.env.USE_UWS || "1") !== "0" && !!uWS;

const SYMBOLS = /** @type {const} */ (["XAUUSD", "EURUSD", "GBPUSD", "BTCUSD"]);

const PUBLIC_DIR = path.join(__dirname, "public");
const FRONTEND_NODE_MODULES = path.join(__dirname, "frontend", "node_modules");

const DEP_ROUTES = {
  "/deps/react": path.join(FRONTEND_NODE_MODULES, "react", "umd", "react.production.min.js"),
  "/deps/react-dom": path.join(
    FRONTEND_NODE_MODULES,
    "react-dom",
    "umd",
    "react-dom.production.min.js"
  ),
  "/deps/lightweight-charts": path.join(
    FRONTEND_NODE_MODULES,
    "lightweight-charts",
    "dist",
    "lightweight-charts.standalone.production.js"
  ),
};

function nowMs() {
  return Date.now();
}

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

function fmt5(n) {
  return Math.round(n * 100000) / 100000;
}

function fmt2(n) {
  return Math.round(n * 100) / 100;
}

function parseSymbols(query) {
  const m = /(?:^|&)symbols=([^&]+)/.exec(query || "");
  if (!m) return null;
  const raw = decodeURIComponent(m[1] || "");
  const requested = raw
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  if (!requested.length) return null;
  const set = new Set();
  for (const s of requested) {
    if (SYMBOLS.includes(s)) set.add(s);
  }
  return set.size ? set : null;
}

function contentTypeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".html") return "text/html; charset=utf-8";
  if (ext === ".css") return "text/css; charset=utf-8";
  if (ext === ".js") return "application/javascript; charset=utf-8";
  if (ext === ".json") return "application/json; charset=utf-8";
  if (ext === ".svg") return "image/svg+xml";
  if (ext === ".png") return "image/png";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".ico") return "image/x-icon";
  return "application/octet-stream";
}

function tryReadFile(filePath) {
  try {
    const data = fs.readFileSync(filePath);
    return { ok: true, data };
  } catch (e) {
    return { ok: false, error: e };
  }
}

function resolvePublicFile(urlPath) {
  const cleaned = (urlPath || "/").split("?")[0].split("#")[0];
  const rel = cleaned === "/" ? "/index.html" : cleaned;
  const joined = path.join(PUBLIC_DIR, rel);
  const normalized = path.normalize(joined);
  if (!normalized.startsWith(PUBLIC_DIR)) return null;
  return normalized;
}

function makeInitialMarket() {
  return {
    XAUUSD: { mid: 2150, spread: 0.25, vol: 0.55, min: 1600, max: 3200 },
    EURUSD: { mid: 1.085, spread: 0.00012, vol: 0.0001, min: 1.02, max: 1.15 },
    GBPUSD: { mid: 1.275, spread: 0.00018, vol: 0.00012, min: 1.18, max: 1.36 },
    BTCUSD: { mid: 65000, spread: 8, vol: 45, min: 10000, max: 200000 },
  };
}

function safeSend(ws, data) {
  const buffered =
    typeof ws.getBufferedAmount === "function" ? ws.getBufferedAmount() : ws.bufferedAmount || 0;
  if (buffered > 1_000_000) return false;
  try {
    ws.send(data);
  } catch {
    return false;
  }
  return true;
}

function makeHello(symbolSet) {
  return JSON.stringify({
    type: "hello",
    ts: nowMs(),
    symbols: Array.from(symbolSet),
    throttleHintHz: Math.max(1, Math.round(1000 / BROADCAST_FLUSH_MS)),
  });
}

async function connectRedis() {
  if (!createClient) return { redisConnected: false, redisPub: null, redisSub: null };

  const redisPub = createClient({ url: REDIS_URL, socket: { reconnectStrategy: false } });
  const redisSub = createClient({ url: REDIS_URL, socket: { reconnectStrategy: false } });

  let redisConnected = false;
  let redisErrOnce = false;
  const logRedisErr = (tag) => (err) => {
    if (!redisConnected) {
      if (redisErrOnce) return;
      redisErrOnce = true;
    }
    console.error(tag, err);
  };
  redisPub.on("error", logRedisErr("[redisPub]"));
  redisSub.on("error", logRedisErr("[redisSub]"));

  try {
    await redisPub.connect();
    await redisSub.connect();
    redisConnected = true;
    return { redisConnected, redisPub, redisSub };
  } catch {
    console.warn(`[ws-gateway] Redis not reachable at ${REDIS_URL}; running in local-only mode (no Redis).`);
    try {
      await redisPub.disconnect();
    } catch {}
    try {
      await redisSub.disconnect();
    } catch {}
    return { redisConnected: false, redisPub: null, redisSub: null };
  }
}

function serveHttpFallback(req, res, statsProvider) {
  const url = req.url || "/";
  const pathname = url.split("?")[0] || "/";

  if (pathname === "/health") {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end("ok");
    return;
  }

  if (pathname === "/stats") {
    res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(statsProvider()));
    return;
  }

  if (DEP_ROUTES[pathname]) {
    const depPath = DEP_ROUTES[pathname];
    const r = tryReadFile(depPath);
    if (!r.ok) {
      res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      res.end("Dependency not found. Run: cd frontend && npm.cmd install\nMissing: " + depPath);
      return;
    }
    res.writeHead(200, { "content-type": "application/javascript; charset=utf-8" });
    res.end(r.data);
    return;
  }

  const filePath = resolvePublicFile(pathname);
  if (!filePath) {
    res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
    res.end("bad request");
    return;
  }
  const r = tryReadFile(filePath);
  if (!r.ok) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("not found");
    return;
  }
  res.writeHead(200, { "content-type": contentTypeFor(filePath) });
  res.end(r.data);
}

async function start() {
  const { redisConnected, redisPub, redisSub } = await connectRedis();

  // Connection groups (per symbol) to avoid filtering per client per tick.
  /** @type {Record<string, Set<any>>} */
  const groups = Object.fromEntries(SYMBOLS.map((s) => [s, new Set()]));

  let connections = 0;
  let msgsIn = 0;
  let msgsOut = 0;

  // Latest-per-symbol payload buffer (broadcast throttled)
  /** @type {Record<string, string>} */
  const latestPayload = Object.fromEntries(SYMBOLS.map((s) => [s, ""]));

  function updateLatest(payload) {
    // minimal symbol extraction
    let symbol = null;
    const sIdx = payload.indexOf('"s":"');
    if (sIdx !== -1) {
      const start = sIdx + 5;
      const end = payload.indexOf('"', start);
      if (end !== -1) symbol = payload.slice(start, end);
    }
    if (!symbol || !SYMBOLS.includes(symbol)) return;
    latestPayload[symbol] = payload;
    msgsIn++;
  }

  if (redisConnected) {
    await redisSub.subscribe("prices", (payload) => updateLatest(payload));
  }

  // Local simulator feeds updateLatest directly (and publishes to Redis if available)
  const market = makeInitialMarket();
  const lastMid = Object.fromEntries(SYMBOLS.map((s) => [s, market[s].mid]));

  let simStopped = false;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  (async function simulatorLoop() {
    while (!simStopped) {
      const started = nowMs();
      const ts = started;

      const multi = redisConnected ? redisPub.multi() : null;
      for (const symbol of SYMBOLS) {
        const cfg = market[symbol];
        const drift = (Math.random() - 0.5) * cfg.vol;
        const nextMid = clamp(lastMid[symbol] + drift, cfg.min, cfg.max);
        lastMid[symbol] = nextMid;

        const bid = nextMid - cfg.spread / 2;
        const ask = nextMid + cfg.spread / 2;

        const msg = {
          t: ts,
          s: symbol,
          bid: symbol === "EURUSD" || symbol === "GBPUSD" ? fmt5(bid) : fmt2(bid),
          ask: symbol === "EURUSD" || symbol === "GBPUSD" ? fmt5(ask) : fmt2(ask),
        };
        const payload = JSON.stringify(msg);

        // always update local buffer (used for throttled client flush)
        updateLatest(payload);

        if (multi) {
          multi.publish("prices", payload);
          multi.set(`price:${symbol}`, payload, { EX: 15 });
        }
      }

      if (multi) {
        try {
          await multi.exec();
        } catch {}
      }

      const elapsed = nowMs() - started;
      await sleep(Math.max(0, PRICE_TICK_MS - elapsed));
    }
  })();

  // Broadcast flush loop (throttling buffer)
  const flushTimer = setInterval(() => {
    for (const symbol of SYMBOLS) {
      const payload = latestPayload[symbol];
      if (!payload) continue;
      const set = groups[symbol];
      if (!set || set.size === 0) continue;
      for (const ws of set) {
        if (ws.__closed) continue;
        if (safeSend(ws, payload)) msgsOut++;
      }
    }
  }, BROADCAST_FLUSH_MS);

  function stats() {
    return {
      connections,
      msgsIn,
      msgsOut,
      symbols: SYMBOLS,
      // Generation cadence (simulator/redis updates)
      priceTickMs: PRICE_TICK_MS,
      // Broadcast cadence (throttling buffer)
      broadcastFlushMs: BROADCAST_FLUSH_MS,
      // Back-compat alias for earlier gateway implementations/tools
      priceIntervalMs: BROADCAST_FLUSH_MS,
      redisConnected,
      wsBackend: USE_UWS ? "uWebSockets.js" : "ws",
    };
  }

  function onOpen(ws, symbolSet) {
    connections++;
    ws.__closed = false;
    ws.symbols = symbolSet;
    for (const s of symbolSet) groups[s].add(ws);
    safeSend(ws, makeHello(symbolSet));
  }

  function onClose(ws) {
    if (ws.__closed) return;
    ws.__closed = true;
    connections--;
    const symbolSet = ws.symbols || new Set();
    for (const s of symbolSet) groups[s]?.delete(ws);
  }

  function onMessage(ws, dataStr) {
    let parsed;
    try {
      parsed = JSON.parse(dataStr);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object") return;
    if (parsed.type !== "sub" && parsed.type !== "unsub") return;
    if (!Array.isArray(parsed.symbols)) return;

    const next = new Set(ws.symbols || SYMBOLS);
    for (const raw of parsed.symbols) {
      const s = String(raw || "").toUpperCase();
      if (!SYMBOLS.includes(s)) continue;
      if (parsed.type === "sub") next.add(s);
      else next.delete(s);
    }

    const prev = ws.symbols || new Set();
    for (const s of prev) if (!next.has(s)) groups[s]?.delete(ws);
    for (const s of next) if (!prev.has(s)) groups[s]?.add(ws);
    ws.symbols = next;
    safeSend(ws, JSON.stringify({ type: "subAck", symbols: Array.from(next) }));
  }

  /** @type {{ close?: () => void } | null} */
  let serverHandle = null;

  if (USE_UWS) {
    const app = uWS
      .App({})
      .get("/health", (res) => res.writeStatus("200 OK").end("ok"))
      .get("/stats", (res) => {
        res.writeHeader("content-type", "application/json").end(JSON.stringify(stats()));
      })
      .get("/*", (res, req) => {
        const url = req.getUrl();
        const depPath = DEP_ROUTES[url];
        if (depPath) {
          const r = tryReadFile(depPath);
          if (!r.ok) {
            res
              .writeStatus("500 Internal Server Error")
              .writeHeader("content-type", "text/plain; charset=utf-8")
              .end("Dependency not found. Run: cd frontend && npm.cmd install\nMissing: " + depPath);
            return;
          }
          res.writeHeader("content-type", "application/javascript; charset=utf-8").end(r.data);
          return;
        }

        const filePath = resolvePublicFile(url);
        if (!filePath) return res.writeStatus("400 Bad Request").end("bad request");
        const r = tryReadFile(filePath);
        if (!r.ok) return res.writeStatus("404 Not Found").end("not found");
        res.writeHeader("content-type", contentTypeFor(filePath)).end(r.data);
      })
      .ws("/ws", {
        compression: 0,
        maxPayloadLength: 16 * 1024,
        idleTimeout: 60,
        upgrade: (res, req, context) => {
          const key = req.getHeader("sec-websocket-key");
          const protocol = req.getHeader("sec-websocket-protocol");
          const extensions = req.getHeader("sec-websocket-extensions");
          const query = req.getQuery();
          res.upgrade(
            { query, symbols: parseSymbols(query) || new Set(SYMBOLS) },
            key,
            protocol,
            extensions,
            context
          );
        },
        open: (ws) => onOpen(ws, ws.symbols || new Set(SYMBOLS)),
        close: (ws) => onClose(ws),
        message: (ws, message, isBinary) => {
          if (isBinary) return;
          onMessage(ws, Buffer.from(message).toString("utf8"));
        },
      });

    app.listen(PORT, (token) => {
      if (!token) {
        console.error(`[ws-gateway] Failed to listen on :${PORT}`);
        process.exit(1);
      }
      console.log(`[ws-gateway] Listening on :${PORT} (backend=uWS)`);
    });

    serverHandle = { close: () => {} };
  } else {
    const server = http.createServer((req, res) => serveHttpFallback(req, res, stats));
    const wss = new WebSocketServer({ server, path: "/ws" });

    wss.on("connection", (ws, req) => {
      const qIdx = (req.url || "").indexOf("?");
      const query = qIdx === -1 ? "" : (req.url || "").slice(qIdx + 1);
      onOpen(ws, parseSymbols(query) || new Set(SYMBOLS));

      ws.on("message", (data) => onMessage(ws, data.toString("utf8")));
      ws.on("close", () => onClose(ws));
    });

    server.listen(PORT, () => {
      console.log(`[ws-gateway] Listening on :${PORT} (backend=ws fallback)`);
    });

    serverHandle = {
      close: () => {
        try {
          wss.close();
        } catch {}
        try {
          server.close();
        } catch {}
      },
    };
  }

  const logTimer = setInterval(() => {
    const groupSizes = SYMBOLS.map((s) => `${s}:${groups[s].size}`).join(" ");
    console.log(`[ws-gateway] conns=${connections} in/s=${msgsIn} out/s=${msgsOut} groups={${groupSizes}}`);
    msgsIn = 0;
    msgsOut = 0;
  }, 1000);

  const shutdown = async (signal) => {
    console.log(`[ws-gateway] ${signal} received, shutting down...`);
    simStopped = true;
    clearInterval(flushTimer);
    clearInterval(logTimer);
    try {
      serverHandle?.close?.();
    } catch {}
    if (redisConnected) {
      try {
        await redisSub.unsubscribe("prices");
      } catch {}
      try {
        await redisSub.quit();
      } catch {}
      try {
        await redisPub.quit();
      } catch {}
    }
    process.exit(0);
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

module.exports = { start, SYMBOLS };

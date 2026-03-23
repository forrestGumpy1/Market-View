# Market Terminal (Exness-style demo)

This repo contains:

- `server.js` — entrypoint for the WebSocket price gateway (implementation in `ServerGateWay.js`)
- `public/` — No-build React terminal UI (served by `server.js`)
- `frontend/` — Optional Vite app (may not run on locked-down machines)
- `docker-compose.yml` — Redis + Postgres (infra)

## Run (local)

Note (PowerShell): if `npm` is blocked by execution policy (`npm.ps1 cannot be loaded`), use `npm.cmd`.

1) Install deps + run (Windows):

```powershell
.\run.cmd
```

2) Open in browser:

```powershell
http://127.0.0.1:3001
```

### Infra (optional)

```powershell
docker compose up -d
```

If Docker isn’t installed, the server runs in “local-only” mode (still streams prices to the UI).

### Optional: Vite frontend

Some environments block Node from spawning subprocesses, which breaks Vite/esbuild. The no-build UI in `public/` works
without Vite.

If your machine allows it:

```powershell
cd frontend; npm.cmd run dev
```

### One-click (Windows)

After installing deps once:

```powershell
.\run-dev.cmd
```

Or fully automatic (installs deps if needed, then opens the browser):

```powershell
.\run.cmd
```

## Config

- Gateway: `PORT` (default `3001`), `REDIS_URL`, `PRICE_TICK_MS`, `BROADCAST_FLUSH_MS`, `USE_UWS`
- Frontend: `VITE_WS_BASE` (default `ws://localhost:3001/ws`)

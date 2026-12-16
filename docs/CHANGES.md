# Project Change Log

## 2026-12-10 14:07 +06:00 — Branch: `main`

### Summary
Upgraded the **MikroTik API Configuration** module (`MikrotikView.tsx`), API client, polling engine, and Express backend to support full **Real-Time Monitoring** alongside REST API Pull and LAN Push modes — including Native RouterOS Binary API (`TCP 8728` / `TLS 8729`), Hybrid Real-Time mode (`API + Webhook + Syslog Push`), instant `/ppp profile` (`on-up`/`on-down`) & `/tool netwatch` webhooks, remote UDP Syslog packet ingestion, configurable fallback polling intervals (`3s`/`5s`/`10s`/`30s`), live ping/router telemetry testing, and a 4-tab One-Click RouterOS Script Generator modal.

### Why
- Polling-only REST setups introduced delay in detecting PPPoE customer logins/disconnects, POP downtime, and RouterOS event logs.
- Operators needed a bilingual (Bengali + English), light/glassmorphism interface to configure Hybrid Real-Time monitoring, test API auth & ping latency (`RouterOS version`, `Board Name`, `CPU/Uptime`), and copy pre-filled RouterOS CLI scripts directly into MikroTik terminals.

### Modified & Added Files
- **Modified `src/types/portal.ts`:** Added `MikrotikConnectionMode` (`'rest' | 'native' | 'hybrid' | 'push'`), `MikrotikSyslogTopic`, `MikrotikPollingIntervalSec`, `MikrotikRouterInfo`, `MikrotikLiveLogItem`, and expanded `MikrotikStatusSnapshot` & `NetworkConnectionSummary`.
- **Added `server/mikrotikClient.ts`:** Implemented pure-Node RouterOS binary protocol API client (TCP `8728` / TLS `8729` with legacy MD5 challenge auth fallback), `/system/resource` + `/system/identity` connection & ping verification (`testMikrotikConnection`), Native PPPoE pull (`pullMikrotikNativeSessions`), and instant single-session webhook state updates (`buildSingleWebhookSessionUpdate`).
- **Added `server/mikrotikSyslog.ts`:** Implemented RouterOS Syslog packet parser (`parseMikrotikSyslogPacket`), topic matcher (`syslogMatchesTopics`), and non-serverless UDP socket manager (`mikrotikSyslogManager`).
- **Modified `server/networkApi.ts`, `server/app.ts`, `server.ts`, `src/api/client.ts`, `src/App.tsx`, `src/components/MikrotikView.tsx`, `server/mikrotikClient.test.ts`:** Full real-time MikroTik sync, webhook, syslog, and script generator integration.

## 2026-12-10 13:45 +06:00 — Branch: `main`

### Summary
Fixed localhost accessibility and stale Service Worker caching conflicts when switching from Vite dev mode to hardened production mode.

## 2026-12-10 13:40 +06:00 — Branch: `main`

### Summary
Added layered backend, transport, and browser-inspection security hardening (`server/transportCrypto.ts`, ECDH P-256 + HKDF-SHA256 + AES-256-GCM transport encryption, strict security headers, rate limits, and cache cleanup on logout).

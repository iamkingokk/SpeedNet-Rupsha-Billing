import 'dotenv/config';
import http from 'http';
import path from 'path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import {
  createApiApp,
  getNetworkStreamViewerCount,
  hydrateFromSheets,
  runScheduledDiscordCheck,
  runScheduledNetworkSync,
} from './server/app.js';

const PORT = Number(process.env.PORT) || 3000;

async function startServer() {
  const app = createApiApp();
  const httpServer = http.createServer(app);

  // Vite dev middleware or production static assets
  if (process.env.NODE_ENV !== 'production') {
    const disableHmr = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: disableHmr ? false : { server: httpServer },
        ws: disableHmr ? false : undefined,
      },
      appType: 'spa',
    });
    if (disableHmr) {
      app.get('/@vite/client', (_req, res) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(`
import "/node_modules/vite/dist/client/env.mjs";
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url) { return url; }
export class ErrorOverlay extends HTMLElement {}
`);
      });
    }
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    // Self-unregister any legacy Vite dev service worker if a browser visited dev mode earlier
    app.get('/dev-sw.js', (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(
        "self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',()=>self.registration.unregister());"
      );
    });
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('index.html') || filePath.endsWith('sw.js')) {
            res.setHeader('Cache-Control', 'no-store');
          }
        },
      })
    );
    app.get('*', (req, res) => {
      if (
        /\.(js|mjs|css|map|png|svg|ico|json|webmanifest|woff2?)$/i.test(req.path) ||
        req.path.startsWith('/assets/') ||
        req.path.startsWith('/src/') ||
        req.path.startsWith('/@')
      ) {
        res.status(404).end();
        return;
      }
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const host = process.env.HOST?.trim();
  const onListening = () => {
    console.log(`SpeedNet Rupsha Billing Portal running on http://localhost:${PORT}`);
    // Hydrate Google Sheets in background so port 3000 is ready immediately
    void hydrateFromSheets(true).catch((err) => {
      console.warn('[Startup Sheets Warmup]', err instanceof Error ? err.message : String(err));
    });
    // Run initial Discord & network auto-sync checks shortly after boot, then check periodically
    setTimeout(() => void runScheduledDiscordCheck(), 4000);
    setInterval(() => void runScheduledDiscordCheck(), 60_000);
    setTimeout(() => void runScheduledNetworkSync(true), 5000);
    let tickCount = 0;
    setInterval(() => {
      tickCount += 1;
      if (getNetworkStreamViewerCount() > 0 || tickCount % 3 === 0) {
        void runScheduledNetworkSync();
      }
    }, 1_000);
  };
  if (host) {
    httpServer.listen(PORT, host, onListening);
  } else {
    httpServer.listen(PORT, onListening);
  }
}

startServer();

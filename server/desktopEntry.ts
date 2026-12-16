import http from 'http';
import os from 'os';
import path from 'path';
import express from 'express';
import {
  createApiApp,
  getNetworkStreamViewerCount,
  hydrateFromSheets,
  runScheduledDiscordCheck,
  runScheduledNetworkSync,
} from './app.js';

export interface DesktopBackendHandle {
  port: number;
  lanUrls: string[];
  close: () => Promise<void>;
}

function collectLanUrls(port: number): string[] {
  const urls: string[] = [];
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const addr of list || []) {
      if (addr.family === 'IPv4' && !addr.internal && !addr.address.startsWith('169.254.')) {
        urls.push(`http://${addr.address}:${port}`);
      }
    }
  }
  return Array.from(new Set(urls));
}

function listenWithFallback(
  server: http.Server,
  startPort: number,
  bindHost = '0.0.0.0',
  maxAttempts = 16
): Promise<number> {
  return new Promise((resolve, reject) => {
    let attempt = 0;
    const tryListen = (port: number) => {
      const onError = (err: NodeJS.ErrnoException) => {
        server.removeListener('listening', onListening);
        if (err.code === 'EADDRINUSE' && attempt < maxAttempts - 1) {
          attempt += 1;
          tryListen(port + 1);
        } else {
          reject(err);
        }
      };
      const onListening = () => {
        server.removeListener('error', onError);
        resolve(port);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, bindHost);
    };
    tryListen(startPort);
  });
}

export async function startDesktopBackend(options: {
  distDir: string;
  preferredPort?: number;
  bindHost?: string;
}): Promise<DesktopBackendHandle> {
  const app = createApiApp();
  const distDir = path.resolve(options.distDir);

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

  const httpServer = http.createServer(app);
  const activePort = await listenWithFallback(
    httpServer,
    Number(options.preferredPort || process.env.PORT) || 3000,
    options.bindHost || '0.0.0.0'
  );
  process.env.SPEEDNET_ACTIVE_PORT = String(activePort);

  // Hydrate Online Google Sheets + Neon PostgreSQL in background right away
  void hydrateFromSheets(true).catch((err) => {
    console.warn('[Desktop Sheets Warmup]', err instanceof Error ? err.message : String(err));
  });

  const discordStartupTimer = setTimeout(() => void runScheduledDiscordCheck(), 4000);
  const discordInterval = setInterval(() => void runScheduledDiscordCheck(), 60_000);

  let closed = false;
  let networkTimer: ReturnType<typeof setTimeout> | null = null;
  const runAdaptiveNetworkLoop = async () => {
    if (closed) return;
    try {
      await runScheduledNetworkSync(false);
    } catch {
      // keep background loop alive
    }
    if (closed) return;
    const nextMs = getNetworkStreamViewerCount() > 0 ? 1500 : 8000;
    networkTimer = setTimeout(() => void runAdaptiveNetworkLoop(), nextMs);
  };
  networkTimer = setTimeout(() => void runAdaptiveNetworkLoop(), 3000);

  return {
    port: activePort,
    lanUrls: collectLanUrls(activePort),
    close: async () => {
      closed = true;
      clearTimeout(discordStartupTimer);
      clearInterval(discordInterval);
      if (networkTimer) clearTimeout(networkTimer);
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
      });
    },
  };
}

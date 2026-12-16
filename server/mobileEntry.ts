import fs from 'fs';
import path from 'path';
import { startDesktopBackend } from './desktopEntry.js';

function loadMobileEnvFile(envFilePath: string): void {
  if (!envFilePath || !fs.existsSync(envFilePath)) return;
  try {
    const content = fs.readFileSync(envFilePath, 'utf-8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = line.slice(0, eqIdx).trim();
      let val = line.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (key && val && !process.env[key]) {
        process.env[key] = val;
      }
    }
  } catch {
    // ignore malformed optional env file
  }
}

async function bootMobileLocalServer(): Promise<void> {
  const dataDir = process.env.SPEEDNET_DATA_DIR || path.resolve(process.cwd(), 'data');
  const distDir = process.env.SPEEDNET_DIST_DIR || path.resolve(process.cwd(), 'web-dist');
  const envFile = process.env.SPEEDNET_ENV_FILE || path.join(path.dirname(dataDir), 'speednet.env');

  fs.mkdirSync(dataDir, { recursive: true });
  process.env.SPEEDNET_DATA_DIR = dataDir;
  process.env.SPEEDNET_ENV_FILE = envFile;
  process.env.SPEEDNET_MOBILE_LOCAL = '1';
  process.env.NODE_ENV = 'production';

  loadMobileEnvFile(envFile);

  const preferredPort = Number(process.env.SPEEDNET_MOBILE_PORT || process.env.PORT) || 3000;
  // Bind strictly to 127.0.0.1 inside the phone so no external device on WiFi can reach the phone's local API
  const handle = await startDesktopBackend({
    distDir,
    preferredPort,
    bindHost: '127.0.0.1',
  });

  try {
    fs.writeFileSync(path.join(dataDir, '.mobile-port'), String(handle.port), 'utf-8');
  } catch {
    // ignore port file write errors
  }

  console.log(`[SpeedNet Mobile Local] Ready on http://127.0.0.1:${handle.port}`);
}

bootMobileLocalServer().catch((err) => {
  console.error('[SpeedNet Mobile Local] Boot error:', err);
});

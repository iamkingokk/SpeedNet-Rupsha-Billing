import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const require = createRequire(path.join(rootDir, 'package.json'));
const esbuild = require('esbuild');

async function main() {
  const distDir = path.join(rootDir, 'dist');
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error('Frontend build missing! Run `npm run build` in the root folder first.');
  }

  const backendOutDir = path.join(__dirname, 'backend');
  const webDistOutDir = path.join(__dirname, 'web-dist');
  const resourcesGasDir = path.join(__dirname, 'resources', 'google-apps-script');
  const assetsDir = path.join(__dirname, 'assets');

  fs.mkdirSync(backendOutDir, { recursive: true });
  fs.mkdirSync(resourcesGasDir, { recursive: true });
  fs.mkdirSync(assetsDir, { recursive: true });

  console.log('[desktop-build] Bundling Express + MikroTik + Neon backend with esbuild...');
  await esbuild.build({
    entryPoints: [path.join(rootDir, 'server', 'desktopEntry.ts')],
    outfile: path.join(backendOutDir, 'server.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    sourcemap: false,
    logLevel: 'info',
  });

  console.log('[desktop-build] Copying Vite frontend dist/...');
  fs.rmSync(webDistOutDir, { recursive: true, force: true });
  fs.cpSync(distDir, webDistOutDir, { recursive: true, force: true });

  const gasSrc = path.join(rootDir, 'google-apps-script', 'Code.gs');
  if (fs.existsSync(gasSrc)) {
    fs.copyFileSync(gasSrc, path.join(resourcesGasDir, 'Code.gs'));
  }

  const iconSrc = path.join(rootDir, 'public', 'pwa-512x512.png');
  if (fs.existsSync(iconSrc)) {
    fs.copyFileSync(iconSrc, path.join(assetsDir, 'icon.png'));
  }

  console.log('[desktop-build] Desktop backend & web assets ready!');
}

main().catch((err) => {
  console.error('[desktop-build] Failed:', err);
  process.exit(1);
});

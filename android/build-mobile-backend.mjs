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
    throw new Error('Frontend build missing! Run `npm run build` first.');
  }

  const outDir = path.join(__dirname, 'app', 'src', 'main', 'assets', 'nodejs-backend');
  const gasOutDir = path.join(outDir, 'google-apps-script');
  fs.mkdirSync(gasOutDir, { recursive: true });

  console.log('[mobile-build] Bundling Express + MikroTik + Neon backend for Android Node 18...');
  await esbuild.build({
    entryPoints: [path.join(rootDir, 'server', 'mobileEntry.ts')],
    outfile: path.join(outDir, 'server.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    sourcemap: false,
    logLevel: 'info',
  });

  const gasSrc = path.join(rootDir, 'google-apps-script', 'Code.gs');
  if (fs.existsSync(gasSrc)) {
    fs.copyFileSync(gasSrc, path.join(gasOutDir, 'Code.gs'));
  }

  // Build stamp so Android extracts fresh server.cjs + web-dist cleanly whenever APK is updated
  fs.writeFileSync(path.join(outDir, 'version.txt'), String(Date.now()), 'utf-8');

  console.log('[mobile-build] Android local Node.js backend ready (zero credentials bundled)!');
}

main().catch((err) => {
  console.error('[mobile-build] Failed:', err);
  process.exit(1);
});

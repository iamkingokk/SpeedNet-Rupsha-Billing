const { app, BrowserWindow, Menu, Tray, clipboard, dialog, ipcMain, nativeImage, shell } = require('electron');
const fs = require('fs');
const path = require('path');

// Single-instance lock so double-clicking desktop icon focuses existing live window
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

let mainWindow = null;
let tray = null;
let backendHandle = null;
let isQuitting = false;
let trayTipShown = false;

function parseEnvFile(content) {
  const out = {};
  for (const rawLine of String(content || '').split(/\r?\n/)) {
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
    if (key) out[key] = val;
  }
  return out;
}

function bootstrapDesktopEnv() {
  const userDataDir = app.getPath('userData');
  const dataDir = path.join(userDataDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });

  const envFilePath = path.join(userDataDir, 'speednet.env');
  const defaultOnlineDbPath = path.join(__dirname, 'backend', 'default-online-db.json');
  let bundledDefaults = {};
  if (fs.existsSync(defaultOnlineDbPath)) {
    try {
      bundledDefaults = JSON.parse(fs.readFileSync(defaultOnlineDbPath, 'utf-8')) || {};
    } catch {
      bundledDefaults = {};
    }
  }

  if (!fs.existsSync(envFilePath)) {
    // Also check if a sibling .env exists during dev testing
    const devEnvPath = path.resolve(__dirname, '..', '.env');
    if (!app.isPackaged && fs.existsSync(devEnvPath)) {
      fs.copyFileSync(devEnvPath, envFilePath);
    } else {
      const initialLines = [
        '# SpeedNet Rupsha Billing — Online Database Config',
        '# Restart the app after editing this file manually.',
        '',
        bundledDefaults.GOOGLE_APPS_SCRIPT_URL
          ? `GOOGLE_APPS_SCRIPT_URL=${bundledDefaults.GOOGLE_APPS_SCRIPT_URL}`
          : '# GOOGLE_APPS_SCRIPT_URL=https://script.google.com/macros/s/YOUR_DEPLOY_ID/exec',
        bundledDefaults.NEON_DATABASE_URL
          ? `NEON_DATABASE_URL=${bundledDefaults.NEON_DATABASE_URL}`
          : '# NEON_DATABASE_URL=postgresql://user:pass@ep-xxxx.aws.neon.tech/neondb?sslmode=require',
        '# PORT=3000',
        '',
      ];
      fs.writeFileSync(envFilePath, initialLines.join('\n'), 'utf-8');
    }
  }

  try {
    const loaded = parseEnvFile(fs.readFileSync(envFilePath, 'utf-8'));
    // If an existing empty speednet.env has no GOOGLE_APPS_SCRIPT_URL yet but installer includes bundled default, apply it
    if (!loaded.GOOGLE_APPS_SCRIPT_URL && bundledDefaults.GOOGLE_APPS_SCRIPT_URL) {
      loaded.GOOGLE_APPS_SCRIPT_URL = bundledDefaults.GOOGLE_APPS_SCRIPT_URL;
      fs.appendFileSync(
        envFilePath,
        `\nGOOGLE_APPS_SCRIPT_URL=${bundledDefaults.GOOGLE_APPS_SCRIPT_URL}\n`,
        'utf-8'
      );
    }
    if (!loaded.NEON_DATABASE_URL && bundledDefaults.NEON_DATABASE_URL) {
      loaded.NEON_DATABASE_URL = bundledDefaults.NEON_DATABASE_URL;
      fs.appendFileSync(
        envFilePath,
        `\nNEON_DATABASE_URL=${bundledDefaults.NEON_DATABASE_URL}\n`,
        'utf-8'
      );
    }
    for (const [key, value] of Object.entries(loaded)) {
      if (value && !process.env[key]) {
        process.env[key] = value;
      }
    }
  } catch (err) {
    console.warn('[Desktop Env]', err && err.message ? err.message : err);
  }

  process.env.NODE_ENV = 'production';
  process.env.SPEEDNET_DESKTOP_APP = '1';
  process.env.SPEEDNET_DATA_DIR = dataDir;
  process.env.SPEEDNET_ENV_FILE = envFilePath;
  process.env.SPEEDNET_RESOURCES_DIR = app.isPackaged
    ? process.resourcesPath
    : path.resolve(__dirname, '..');

  return { dataDir, envFilePath };
}

function getAppIconPath() {
  const packagedIcon = path.join(__dirname, 'assets', 'icon.png');
  if (fs.existsSync(packagedIcon)) return packagedIcon;
  const fallback = path.resolve(__dirname, '..', 'public', 'pwa-512x512.png');
  return fs.existsSync(fallback) ? fallback : undefined;
}

function createTray(port, lanUrls, envFilePath) {
  const iconPath = getAppIconPath();
  const trayIcon = iconPath
    ? nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 })
    : nativeImage.createEmpty();

  tray = new Tray(trayIcon);
  tray.setToolTip(`SpeedNet Rupsha Billing — Running on port ${port}`);

  const buildMenu = () => {
    const loginSettings = app.getLoginItemSettings();
    const lanItems =
      lanUrls.length > 0
        ? lanUrls.map((url) => ({
            label: `Copy Mobile LAN URL: ${url}`,
            click: () => clipboard.writeText(url),
          }))
        : [{ label: `Local URL: http://localhost:${port}`, enabled: false }];

    return Menu.buildFromTemplate([
      {
        label: 'Open SpeedNet Rupsha Billing',
        click: () => {
          if (mainWindow) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.show();
            mainWindow.focus();
          }
        },
      },
      { type: 'separator' },
      ...lanItems,
      {
        label: 'Open Online DB Config (speednet.env)',
        click: () => void shell.openPath(envFilePath),
      },
      {
        label: 'Start automatically with Windows',
        type: 'checkbox',
        checked: Boolean(loginSettings.openAtLogin),
        click: (menuItem) => {
          app.setLoginItemSettings({ openAtLogin: Boolean(menuItem.checked) });
          tray.setContextMenu(buildMenu());
        },
      },
      { type: 'separator' },
      {
        label: 'Quit SpeedNet Completely',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]);
  };

  tray.setContextMenu(buildMenu());
  tray.on('double-click', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

function createMainWindow(port, lanUrls, dataDir, envFilePath) {
  const iconPath = getAppIconPath();

  mainWindow = new BrowserWindow({
    width: 1380,
    height: 860,
    minWidth: 1024,
    minHeight: 680,
    title: 'SpeedNet Rupsha — ISP Billing & MikroTik Live Monitor',
    icon: iconPath,
    backgroundColor: '#f0fdf4',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      additionalArguments: [
        `--speednet-meta=${Buffer.from(
          JSON.stringify({
            version: app.getVersion(),
            serverPort: port,
            lanUrls,
            dataDir,
            envFilePath,
          })
        ).toString('base64')}`,
      ],
    },
  });

  mainWindow.setMenuBarVisibility(false);

  // Open customer router login pages, WhatsApp links, and external URLs in default OS browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) && !url.startsWith(`http://localhost:${port}`)) {
      void shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    mainWindow.focus();
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting && tray) {
      event.preventDefault();
      mainWindow.hide();
      if (!trayTipShown && process.platform === 'win32') {
        trayTipShown = true;
        tray.displayBalloon({
          title: 'SpeedNet Rupsha Live Monitor',
          content:
            'ব্যাকগ্রাউন্ডে MikroTik লাইভ মনিটরিং ও অ্যালার্ট চালু আছে। পুরোপুরি বন্ধ করতে ট্রে আইকনে রাইট-ক্লিক করুন।',
        });
      }
    }
  });

  void mainWindow.loadURL(`http://localhost:${port}/`);
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

app.whenReady().then(async () => {
  const { dataDir, envFilePath } = bootstrapDesktopEnv();

  ipcMain.handle('speednet:open-env-folder', async () => {
    shell.showItemInFolder(envFilePath);
    return true;
  });
  ipcMain.handle('speednet:get-autostart', async () => {
    return Boolean(app.getLoginItemSettings().openAtLogin);
  });
  ipcMain.handle('speednet:set-autostart', async (_event, enabled) => {
    app.setLoginItemSettings({ openAtLogin: Boolean(enabled) });
    return Boolean(app.getLoginItemSettings().openAtLogin);
  });

  try {
    const backendPath = path.join(__dirname, 'backend', 'server.cjs');
    const distDir = path.join(__dirname, 'web-dist');
    const { startDesktopBackend } = require(backendPath);
    backendHandle = await startDesktopBackend({
      distDir,
      preferredPort: Number(process.env.PORT) || 3000,
    });
    createTray(backendHandle.port, backendHandle.lanUrls, envFilePath);
    createMainWindow(backendHandle.port, backendHandle.lanUrls, dataDir, envFilePath);
  } catch (err) {
    dialog.showErrorBox(
      'SpeedNet Rupsha Startup Error',
      `Failed to start embedded local server:\n\n${err && err.stack ? err.stack : String(err)}`
    );
    isQuitting = true;
    app.quit();
  }
});

app.on('before-quit', async () => {
  isQuitting = true;
  if (backendHandle) {
    const handle = backendHandle;
    backendHandle = null;
    await handle.close().catch(() => {});
  }
});

app.on('window-all-closed', () => {
  if (isQuitting) {
    app.quit();
  }
});

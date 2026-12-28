// Electron main process for the Opus Shell desktop app.
// The app starts its own Opus Shell server on this computer, then opens a
// native window pointed at it. No browser, no terminal and no Node install.
import { app, BrowserWindow, Menu, dialog, ipcMain, shell, type MenuItemConstructorOptions } from 'electron';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp, type StaticAsset } from '../../server/src/app';
import { withPairing } from '../../server/src/pair';
import { APP_VERSION } from '../../server/src/version';
import { EMBEDDED_ASSETS } from '../.build/embedded-assets';
import { runOpenRouterLogin } from './openrouter-oauth';

const APP_NAME = 'Opus Shell';

// Tell the server it runs inside the desktop app (shown in Settings).
process.env.OPUS_DESKTOP = '1';

function defaultDataDir(): string {
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), APP_NAME);
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', APP_NAME);
  }
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'opus-shell');
}

const dataDir = process.env.OPUS_DATA_DIR ? path.resolve(process.env.OPUS_DATA_DIR) : defaultDataDir();
const serverConfigPath = path.join(dataDir, 'desktop-server.json');

// The window always loads the UI from the local server. The Settings page can
// point the app at a remote Opus Shell server instead: then all /api calls go there.
let remoteUrl = '';

function cleanServerUrl(raw: unknown): { url: string } | { error: string } {
  if (typeof raw !== 'string') return { error: 'The server address must be text.' };
  const text = raw.trim();
  if (!text) return { url: '' };
  if (!/^https?:\/\//i.test(text)) return { error: 'The address must start with http:// or https://.' };
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return { error: 'That is not a valid address.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { error: 'The address must start with http:// or https://.' };
  }
  if (parsed.username || parsed.password) {
    return { error: 'Do not put a user name or password in the address.' };
  }
  if (parsed.search || parsed.hash) {
    return { error: 'Use only the server address, with no ? or # part.' };
  }
  if (parsed.pathname !== '/' && parsed.pathname !== '') {
    return { error: 'Use only the server address, for example https://opus.example.com (no path).' };
  }
  return { url: parsed.origin };
}

function loadRemoteUrl(): string {
  try {
    if (!fs.existsSync(serverConfigPath)) return '';
    const data = JSON.parse(fs.readFileSync(serverConfigPath, 'utf8'));
    const cleaned = cleanServerUrl(data?.remoteUrl ?? '');
    return 'url' in cleaned ? cleaned.url : '';
  } catch {
    return '';
  }
}

function saveRemoteUrl(url: string): void {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(serverConfigPath, JSON.stringify({ remoteUrl: url }, null, 2) + '\n', 'utf8');
}

const staticAssets: Record<string, StaticAsset> = {};
for (const [key, value] of Object.entries(EMBEDDED_ASSETS)) {
  staticAssets[key] = { body: Buffer.from(value.b64, 'base64'), mime: value.mime };
}

const opusApp = createApp({ dataDir, staticAssets });
// The app listens on all network interfaces so a phone on the same network can
// pair with a QR code. Requests from other computers need a paired device token;
// the app window uses 127.0.0.1, which is always allowed.
const pairing = withPairing(opusApp.handler, { dataDir, requirePair: true });
const server = http.createServer(pairing.handler);

let mainWindow: BrowserWindow | null = null;
let appUrl = '';
let serverClosed = false;

function closeServer(): void {
  if (serverClosed) return;
  serverClosed = true;
  try {
    server.close();
  } catch {
    // already closed
  }
  try {
    opusApp.close();
  } catch {
    // already closed
  }
}

function listen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const onError = () => {
      server.off('listening', onListening);
      resolve(false);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve(true);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '0.0.0.0');
  });
}

async function pickPort(): Promise<number> {
  const explicit = process.env.PORT ? Number(process.env.PORT) : null;
  if (explicit !== null && Number.isInteger(explicit) && explicit >= 1 && explicit <= 65535) {
    if (await listen(explicit)) return explicit;
  }
  for (let p = 3000; p < 3020; p++) {
    if (await listen(p)) return p;
  }
  // All usual ports are busy. Ask the system for any free port.
  if (await listen(0)) {
    const address = server.address();
    if (address && typeof address === 'object') return address.port;
  }
  throw new Error('No free local port was found for the Opus Shell server.');
}

function openSettings(): void {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  void mainWindow.webContents.executeJavaScript("window.location.hash = '#/settings';");
}

function buildMenu(): void {
  const isMac = process.platform === 'darwin';
  const template: MenuItemConstructorOptions[] = [];
  if (isMac) {
    template.push({
      label: APP_NAME,
      submenu: [
        { label: 'Settings…', accelerator: 'Cmd+,', click: openSettings },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    });
  } else {
    template.push({
      label: '&File',
      submenu: [
        { label: 'Settings', accelerator: 'Ctrl+,', click: openSettings },
        { type: 'separator' },
        { role: 'quit', label: 'Quit Opus Shell' },
      ],
    });
  }
  template.push(
    {
      label: '&Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: '&View',
      submenu: [
        { role: 'reload' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: '&Window',
      submenu: [{ role: 'minimize' }, { role: 'close' }],
    },
    {
      label: '&Help',
      submenu: [
        {
          label: 'Open data folder',
          click: () => {
            void shell.openPath(dataDir);
          },
        },
        {
          label: `About ${APP_NAME}`,
          click: () => {
            void dialog.showMessageBox({
              type: 'info',
              title: `About ${APP_NAME}`,
              message: `${APP_NAME} ${APP_VERSION}`,
              detail:
                'A calm AI chat workspace.\n\n' +
                'The app runs its own server on this computer, or connects to a remote Opus Shell server that you choose in Settings.\n' +
                `AI replies need an AI provider. Choose and test one in Settings.\n\nLocal server: ${appUrl}\nRemote server: ${remoteUrl || 'not set'}\nData folder: ${dataDir}`,
              buttons: ['OK'],
            });
          },
        },
      ],
    },
  );
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow(url: string): void {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: APP_NAME,
    backgroundColor: '#F6F2EC',
    show: false,
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:\/\//i.test(target)) void shell.openExternal(target);
    return { action: 'deny' };
  });

  // Keep the window on the app. Open outside links in the normal browser.
  mainWindow.webContents.on('will-navigate', (event, target) => {
    if (target === url || target.startsWith(url)) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(target)) void shell.openExternal(target);
  });

  mainWindow.webContents.on('did-fail-load', (_event, code, description) => {
    if (code === -3) return; // aborted navigation, not an error
    dialog.showErrorBox(APP_NAME, `The app window could not load.\n\n${description} (${code})\n\nPlease start Opus Shell again.`);
  });


  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  void mainWindow.loadURL(url);
}

// Save an OpenRouter key into the settings of the active server. The key never goes to the window.
async function saveOpenRouterKey(key: string): Promise<{ ok: boolean; message?: string }> {
  if (remoteUrl) {
    try {
      const res = await fetch(`${remoteUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ provider: 'openrouter', apiKeys: { openrouter: key } }),
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) return { ok: false, message: `The remote server did not accept the OpenRouter key (HTTP ${res.status}).` };
      return { ok: true };
    } catch {
      return { ok: false, message: 'Could not reach the remote server to save the OpenRouter key.' };
    }
  }
  try {
    const settings = opusApp.store.getStoredSettings();
    settings.apiKeys.openrouter = key;
    settings.provider = 'openrouter';
    opusApp.store.saveSettings(settings);
    return { ok: true };
  } catch (err) {
    return { ok: false, message: `Could not save the OpenRouter key: ${err instanceof Error ? err.message : String(err)}` };
  }
}

let openRouterLoginBusy = false;

function registerIpc(): void {
  ipcMain.handle('opus:get-server', () => ({ remoteUrl, localUrl: appUrl }));

  // One-click OpenRouter sign-in (OAuth PKCE). Each user signs in to their own account.
  ipcMain.handle('opus:openrouter-login', async () => {
    if (openRouterLoginBusy) {
      return { ok: false, message: 'An OpenRouter sign-in is already open in your browser.' };
    }
    openRouterLoginBusy = true;
    try {
      const result = await runOpenRouterLogin({ openExternal: (url) => shell.openExternal(url) });
      if (!result.ok) return result;
      const saved = await saveOpenRouterKey(result.key);
      if (!saved.ok) return saved;
      return {
        ok: true,
        message: 'Signed in to OpenRouter. Free OpenRouter models are now available.',
      };
    } catch (err) {
      return { ok: false, message: `OpenRouter sign-in failed: ${err instanceof Error ? err.message : String(err)}` };
    } finally {
      openRouterLoginBusy = false;
    }
  });

  ipcMain.handle('opus:set-server', (_event, raw: unknown) => {
    const cleaned = cleanServerUrl(raw ?? '');
    if ('error' in cleaned) return { ok: false, error: cleaned.error };
    try {
      saveRemoteUrl(cleaned.url);
    } catch (err) {
      return { ok: false, error: `Could not save the server address: ${err instanceof Error ? err.message : String(err)}` };
    }
    remoteUrl = cleaned.url;
    // A full reload makes every screen use the new server target.
    if (mainWindow) mainWindow.webContents.reload();
    return { ok: true, remoteUrl };
  });

  ipcMain.handle('opus:test-server', async (_event, raw: unknown) => {
    const cleaned = cleanServerUrl(raw ?? '');
    if ('error' in cleaned) return { ok: false, message: cleaned.error };
    if (!cleaned.url) return { ok: false, message: 'Enter the remote server address first.' };
    try {
      const res = await fetch(`${cleaned.url}/api/health`, {
        signal: AbortSignal.timeout(6000),
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) return { ok: false, message: `The server answered with an error (${res.status}).` };
      const data: any = await res.json().catch(() => null);
      if (!data || data.ok !== true || typeof data.apiVersion !== 'number') {
        return { ok: false, message: 'That address answered, but it is not an Opus Shell server.' };
      }
      if (data.apiVersion !== 1) {
        return { ok: false, message: `This app speaks API version 1, but the server speaks version ${data.apiVersion}.` };
      }
      const version = typeof data.version === 'string' ? ` ${data.version}` : '';
      return { ok: true, message: `Opus Shell${version} answered.` };
    } catch (err: any) {
      const message =
        err?.name === 'TimeoutError'
          ? 'The server did not answer in time.'
          : err?.cause?.code === 'ENOTFOUND'
            ? 'That server name was not found.'
            : err?.cause?.code === 'ECONNREFUSED'
              ? 'The server refused the connection.'
              : err?.message || 'Could not reach the server.';
      return { ok: false, message };
    }
  });
}

async function start(): Promise<void> {
  app.setName(APP_NAME);
  remoteUrl = loadRemoteUrl();
  const port = await pickPort();
  appUrl = `http://127.0.0.1:${port}/`;
  registerIpc();
  buildMenu();
  createWindow(appUrl);
  console.log(`[opus-shell] desktop app running at ${appUrl}`);
  console.log(`[opus-shell] data dir: ${dataDir}`);
  console.log(`[opus-shell] remote server: ${remoteUrl || 'not set (using local)'}`);
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const info of addresses ?? []) {
      if (info.family === 'IPv4' && !info.internal) {
        console.log(`[opus-shell] pair a phone: opus-shell pair --remote http://${info.address}:${port}`);
      }
    }
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(start).catch((err) => {
    dialog.showErrorBox(APP_NAME, `Opus Shell could not start.\n\n${err instanceof Error ? err.message : String(err)}`);
    closeServer();
    app.quit();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && appUrl) createWindow(appUrl);
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('before-quit', () => {
    closeServer();
  });
}

process.on('exit', closeServer);

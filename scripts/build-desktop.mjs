// Build the Opus Shell desktop app (Electron) for Linux x64 and Windows x64.
// Each build is a folder with the app, the Electron runtime, the server and the client.
// Output: opus-shell/release/OpusShell-linux-x64/ and opus-shell/release/OpusShell-win32-x64/,
// plus .tar.gz / .zip archives and SHA256SUMS.txt in opus-shell/release/.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build as esbuild } from 'esbuild';
import { packager } from '@electron/packager';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const buildDir = path.join(root, 'build', 'desktop');
const stageDir = path.join(buildDir, 'app');
const outDir = path.join(root, 'release');
const tmpOut = path.join(root, 'release', '.desktop-tmp');
const distDir = path.join(root, 'dist');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const electronPkg = JSON.parse(fs.readFileSync(path.join(root, 'node_modules', 'electron', 'package.json'), 'utf8'));
const ELECTRON_VERSION = electronPkg.version;

const DESKTOP_FILE = `[Desktop Entry]
Type=Application
Name=Opus Shell
Comment=A calm AI chat workspace
Exec=/opt/opus-shell/OpusShell %U
Icon=opus-shell
Terminal=false
Categories=Network;Chat;Utility;
StartupNotify=true
`;

const DEB_CONTROL = `Package: opus-shell-desktop
Version: @VERSION@
Section: network
Priority: optional
Architecture: amd64
Maintainer: Opus Shell <opus-shell@localhost>
Installed-Size: 300000
Depends: libgtk-3-0 | libgtk-3-0t64, libnss3, libxss1, libxtst6, libgbm1, libasound2 | libasound2t64, libatspi2.0-0 | libatspi2.0-0t64, xdg-utils
Description: Opus Shell - a calm AI chat workspace
 A desktop AI chat app with its own window, embedded server and client.
`;

const DEB_POSTINST = `#!/bin/sh
set -e
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q /usr/share/applications || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true
fi
exit 0
`;

// Windows helper: copy the app to the user's Programs folder and make Desktop and Start Menu shortcuts.
const WIN_INSTALL_SCRIPT = `@echo off
setlocal
set "SRC=%~dp0"
set "DEST=%LOCALAPPDATA%\\Programs\\OpusShell"
echo Installing Opus Shell to %DEST% ...
if not exist "%DEST%" mkdir "%DEST%"
xcopy "%SRC%*" "%DEST%\\" /E /I /Y /Q >nul
powershell -NoProfile -ExecutionPolicy Bypass -Command "$d = Join-Path $env:LOCALAPPDATA 'Programs\\OpusShell'; $exe = Join-Path $d 'OpusShell.exe'; $ws = New-Object -ComObject WScript.Shell; $desktop = [Environment]::GetFolderPath('Desktop'); $s1 = $ws.CreateShortcut((Join-Path $desktop 'Opus Shell.lnk')); $s1.TargetPath = $exe; $s1.WorkingDirectory = $d; $s1.IconLocation = $exe + ',0'; $s1.Save(); $start = [Environment]::GetFolderPath('Programs'); $s2 = $ws.CreateShortcut((Join-Path $start 'Opus Shell.lnk')); $s2.TargetPath = $exe; $s2.WorkingDirectory = $d; $s2.IconLocation = $exe + ',0'; $s2.Save(); Start-Process $exe"
echo Opus Shell is installed. Shortcuts are on the Desktop and in the Start Menu.
pause
`;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
};

function run(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, { stdio: 'inherit', ...options });
  if (result.status !== 0) {
    throw new Error(`${path.basename(cmd)} ${args.join(' ')} failed with exit code ${result.status}`);
  }
}

function walk(dir, base = dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, base, out);
    else if (entry.isFile()) out.push('/' + path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function formatMB(bytes) {
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

function folderSize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += folderSize(full);
    else if (entry.isFile()) total += fs.statSync(full).size;
  }
  return total;
}

function rmrf(target) {
  fs.rmSync(target, { recursive: true, force: true });
}

if (!fs.existsSync(path.join(distDir, 'index.html'))) {
  console.error('dist/index.html is missing. Run "npm run build" first (or use "npm run build:desktop").');
  process.exit(1);
}
if (!fs.existsSync(path.join(root, 'packaging', 'desktop', 'icon.png'))) {
  console.error('packaging/desktop/icon.png is missing.');
  process.exit(1);
}

rmrf(buildDir);
rmrf(tmpOut);
fs.mkdirSync(path.join(root, 'packaging', '.build'), { recursive: true });
fs.mkdirSync(stageDir, { recursive: true });
fs.mkdirSync(outDir, { recursive: true });

// 1. Embed the built client files.
const files = walk(distDir).sort();
const entries = [];
for (const webPath of files) {
  const full = path.join(distDir, ...webPath.slice(1).split('/'));
  const ext = path.posix.extname(webPath).toLowerCase();
  const mime = MIME[ext] || 'application/octet-stream';
  const b64 = fs.readFileSync(full).toString('base64');
  entries.push(`  ${JSON.stringify(webPath)}: { b64: ${JSON.stringify(b64)}, mime: ${JSON.stringify(mime)} },`);
}
const assetsModule = `// Generated by scripts/build-desktop.mjs. Do not edit.\nexport const EMBEDDED_ASSETS: Record<string, { b64: string; mime: string }> = {\n${entries.join('\n')}\n};\n`;
fs.writeFileSync(path.join(root, 'packaging', '.build', 'embedded-assets.ts'), assetsModule);
console.log(`[build-desktop] embedded ${files.length} client files`);

// 2. Bundle the Electron main process (server + client assets inside).
await esbuild({
  entryPoints: [path.join(root, 'packaging', 'desktop', 'main.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  outfile: path.join(stageDir, 'main.cjs'),
  logLevel: 'warning',
});

// 2b. Bundle the preload bridge (Settings <-> main process server setting).
await esbuild({
  entryPoints: [path.join(root, 'packaging', 'desktop', 'preload.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  outfile: path.join(stageDir, 'preload.cjs'),
  logLevel: 'warning',
});

// 3. Stage the app folder that Electron runs.
fs.mkdirSync(path.join(stageDir, 'assets'), { recursive: true });
fs.copyFileSync(path.join(root, 'packaging', 'desktop', 'icon.png'), path.join(stageDir, 'assets', 'icon.png'));
fs.writeFileSync(
  path.join(stageDir, 'package.json'),
  JSON.stringify(
    {
      name: 'opus-shell-desktop',
      productName: 'Opus Shell',
      version: pkg.version,
      description: 'Opus Shell — a calm AI chat workspace',
      author: 'Opus Shell',
      license: 'MIT',
      main: 'main.cjs',
      private: true,
    },
    null,
    2,
  ) + '\n',
);
console.log(`[build-desktop] app version ${pkg.version}, Electron ${ELECTRON_VERSION}`);

// 4. Package for Linux and Windows.
const targets = [
  { platform: 'linux', arch: 'x64', name: 'OpusShell-desktop-linux-x64', icon: path.join(root, 'packaging', 'desktop', 'icon.png') },
  { platform: 'win32', arch: 'x64', name: 'OpusShell-desktop-win32-x64', icon: undefined },
];

const builtDirs = [];
for (const target of targets) {
  const paths = await packager({
    dir: stageDir,
    out: tmpOut,
    name: 'OpusShell',
    platform: target.platform,
    arch: target.arch,
    electronVersion: ELECTRON_VERSION,
    overwrite: true,
    asar: true,
    prune: false,
    icon: target.icon,
    executableName: 'OpusShell',
    appVersion: pkg.version,
    appCopyright: 'Opus Shell',
    derefSymlinks: false,
  });
  if (!paths || paths.length === 0) throw new Error(`Packaging for ${target.platform} produced no output.`);
  const built = paths[0];
  const dest = path.join(outDir, target.name);
  rmrf(dest);
  fs.renameSync(built, dest);
  const exeName = target.platform === 'win32' ? 'OpusShell.exe' : 'OpusShell';
  const exePath = path.join(dest, exeName);
  if (!fs.existsSync(exePath)) throw new Error(`${exeName} is missing in ${dest}`);
  if (target.platform === 'linux') fs.chmodSync(exePath, 0o755);
  builtDirs.push({ ...target, dir: dest, exe: exePath });
  console.log(`[build-desktop] ${target.name}: ${formatMB(folderSize(dest))} (${exeName})`);
}
rmrf(tmpOut);

// 4b. Install helpers: Windows install script and a Linux .deb package with app menu entry.
const winDir = builtDirs.find((b) => b.platform === 'win32');
const linuxDir = builtDirs.find((b) => b.platform === 'linux');
if (winDir) {
  fs.writeFileSync(path.join(winDir.dir, 'Install OpusShell.cmd'), WIN_INSTALL_SCRIPT, 'utf8');
  console.log('[build-desktop] added Install OpusShell.cmd to the Windows folder');
}
let debFile = '';
if (linuxDir) {
  const debStage = path.join(buildDir, 'deb');
  rmrf(debStage);
  const optDir = path.join(debStage, 'opt', 'opus-shell');
  fs.mkdirSync(path.dirname(optDir), { recursive: true });
  fs.cpSync(linuxDir.dir, optDir, { recursive: true });
  // The Chromium sandbox helper must be setuid root in an installed package.
  try {
    fs.chmodSync(path.join(optDir, 'chrome-sandbox'), 0o4755);
  } catch {
    // not present on this platform build
  }
  fs.mkdirSync(path.join(debStage, 'usr', 'bin'), { recursive: true });
  fs.symlinkSync('/opt/opus-shell/OpusShell', path.join(debStage, 'usr', 'bin', 'opus-shell'));
  const appsDir = path.join(debStage, 'usr', 'share', 'applications');
  fs.mkdirSync(appsDir, { recursive: true });
  fs.writeFileSync(path.join(appsDir, 'opus-shell.desktop'), DESKTOP_FILE, 'utf8');
  const iconDir = path.join(debStage, 'usr', 'share', 'icons', 'hicolor', '512x512', 'apps');
  fs.mkdirSync(iconDir, { recursive: true });
  fs.copyFileSync(path.join(root, 'packaging', 'desktop', 'icon.png'), path.join(iconDir, 'opus-shell.png'));
  const debianDir = path.join(debStage, 'DEBIAN');
  fs.mkdirSync(debianDir, { recursive: true });
  fs.writeFileSync(path.join(debianDir, 'control'), DEB_CONTROL.replace('@VERSION@', pkg.version), 'utf8');
  fs.writeFileSync(path.join(debianDir, 'postinst'), DEB_POSTINST, 'utf8');
  fs.chmodSync(path.join(debianDir, 'postinst'), 0o755);
  debFile = path.join(outDir, `opus-shell_${pkg.version}_amd64.deb`);
  rmrf(debFile);
  run('dpkg-deb', ['--root-owner-group', '--build', debStage, debFile]);
  rmrf(debStage);
  console.log(`[build-desktop] deb: ${path.basename(debFile)} (${formatMB(fs.statSync(debFile).size)})`);
}

// 5. Archives for easy sharing.
const sums = [];
const archives = [];
const linuxTar = path.join(outDir, 'OpusShell-desktop-linux-x64.tar.gz');
const winZip = path.join(outDir, 'OpusShell-desktop-win32-x64.zip');
rmrf(linuxTar);
rmrf(winZip);
run('tar', ['-czf', linuxTar, '-C', outDir, 'OpusShell-desktop-linux-x64']);
run('zip', ['-qr', winZip, 'OpusShell-desktop-win32-x64'], { cwd: outDir });
archives.push(linuxTar, winZip);
if (debFile) archives.push(debFile);
console.log(`[build-desktop] archives: ${archives.map((f) => `${path.basename(f)} (${formatMB(fs.statSync(f).size)})`).join(', ')}`);

for (const file of archives) sums.push(`${sha256(file)}  ${path.basename(file)}`);
const sumFile = path.join(outDir, 'SHA256SUMS-desktop.txt');
fs.writeFileSync(sumFile, sums.join('\n') + '\n');

// Keep the older single-file executable checksums in place; write desktop ones next to them.
console.log('[build-desktop] done. Desktop builds are in opus-shell/release/.');

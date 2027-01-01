// Build the native Opus Shell desktop app for the current OS (Linux x64 or Windows x64).
// The window is a small C++ program that uses the system webview (WebKitGTK or WebView2).
// It starts "opus-server", which is the Opus Shell server bundled as one executable.
// No Chrome, Chromium or Electron is used or included.
//
// Steps: embed the built client, build the server executable (Node SEA),
// download the webview.h header, compile the window with CMake, then package.
// Output: opus-shell/release/native/ (folder, .tar.gz or .zip, and .deb on Linux).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build as esbuild } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const platform = process.platform;
const buildDir = path.join(root, 'build', 'native');
const nativeSrcDir = path.join(root, 'packaging', 'native');
const webviewDir = path.join(nativeSrcDir, '.build');
const cmakeDir = path.join(buildDir, 'cmake');
const outBase = path.join(root, 'release');
const outDir = path.join(outBase, 'native');
const distDir = path.join(root, 'dist');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const VERSION = pkg.version;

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

const DESKTOP_ENTRY = `[Desktop Entry]
Type=Application
Name=Opus Shell
Comment=AI chat workspace with PC tools
Exec=/opt/opus-shell/OpusShell %U
Icon=opus-shell
Terminal=false
Categories=Network;Chat;Utility;
StartupNotify=true
StartupWMClass=OpusShell
`;

const DEB_CONTROL = `Package: opus-shell-desktop
Version: @VERSION@
Section: network
Priority: optional
Architecture: amd64
Maintainer: Opus Shell <opus-shell@localhost>
Installed-Size: @SIZE@
Depends: libgtk-3-0 | libgtk-3-0t64, libwebkit2gtk-4.1-0, libjavascriptcoregtk-4.1-0, libsoup-3.0-0, libglib2.0-0 | libglib2.0-0t64, xdg-utils
Description: Opus Shell - AI chat workspace with PC tools
 A native desktop AI chat app with its own window, embedded server and client.
 It uses the system webview (WebKitGTK). No browser or Electron is needed.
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

const LINUX_INSTALL = `#!/bin/sh
# Install Opus Shell for this user and add it to the application menu (Start menu).
set -e
SRC="$(cd "$(dirname "$0")" && pwd)"
DATA="\${XDG_DATA_HOME:-$HOME/.local/share}"
APP="$HOME/.local/opt/opus-shell"
mkdir -p "$APP" "$DATA/applications" "$DATA/icons/hicolor/512x512/apps"
cp "$SRC/OpusShell" "$SRC/opus-server" "$APP/"
chmod +x "$APP/OpusShell" "$APP/opus-server"
cp "$SRC/opus-shell.png" "$DATA/icons/hicolor/512x512/apps/opus-shell.png"
cat > "$DATA/applications/opus-shell.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Opus Shell
Comment=AI chat workspace with PC tools
Exec=$APP/OpusShell %U
Icon=opus-shell
Terminal=false
Categories=Network;Chat;Utility;
StartupNotify=true
StartupWMClass=OpusShell
EOF
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q "$DATA/applications" || true
fi
echo "Opus Shell is installed. Open it from the application menu (Start menu)."
`;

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

function run(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, { stdio: 'inherit', ...options });
  if (result.error) throw new Error(`${cmd} could not run: ${result.error.message}`);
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

function folderSize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += folderSize(full);
    else if (entry.isFile()) total += fs.statSync(full).size;
  }
  return total;
}

function formatMB(bytes) {
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

function rmrf(target) {
  fs.rmSync(target, { recursive: true, force: true });
}

function findFile(dir, name) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === name.toLowerCase()) return full;
    if (entry.isDirectory()) {
      const found = findFile(full, name);
      if (found) return found;
    }
  }
  return '';
}

if (platform !== 'linux' && platform !== 'win32') {
  console.error(`[build-native] This script builds Linux and Windows apps. Current system: ${platform}`);
  process.exit(1);
}
if (!fs.existsSync(path.join(distDir, 'index.html'))) {
  console.error('dist/index.html is missing. Run "npm run build" first (or "npm run build:native").');
  process.exit(1);
}

rmrf(buildDir);
rmrf(outDir);
fs.mkdirSync(path.join(root, 'packaging', '.build'), { recursive: true });
fs.mkdirSync(webviewDir, { recursive: true });
fs.mkdirSync(buildDir, { recursive: true });
fs.mkdirSync(outDir, { recursive: true });

// 1. Embed the built client files in the server.
const files = walk(distDir).sort();
const entries = [];
for (const webPath of files) {
  const full = path.join(distDir, ...webPath.slice(1).split('/'));
  const ext = path.posix.extname(webPath).toLowerCase();
  const mime = MIME[ext] || 'application/octet-stream';
  const b64 = fs.readFileSync(full).toString('base64');
  entries.push(`  ${JSON.stringify(webPath)}: { b64: ${JSON.stringify(b64)}, mime: ${JSON.stringify(mime)} },`);
}
const assetsModule = `// Generated by scripts/build-native.mjs. Do not edit.\nexport const EMBEDDED_ASSETS: Record<string, { b64: string; mime: string }> = {\n${entries.join('\n')}\n};\n`;
fs.writeFileSync(path.join(root, 'packaging', '.build', 'embedded-assets.ts'), assetsModule);
console.log(`[build-native] embedded ${files.length} client files`);

// 2. Bundle the desktop server entry and build one executable (Node SEA).
const bundlePath = path.join(buildDir, 'server.cjs');
await esbuild({
  entryPoints: [path.join(root, 'packaging', 'native-server.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  outfile: bundlePath,
  logLevel: 'warning',
});
const blobPath = path.join(buildDir, 'sea-prep.blob');
const seaConfigPath = path.join(buildDir, 'sea-config.json');
fs.writeFileSync(
  seaConfigPath,
  JSON.stringify({ main: bundlePath, output: blobPath, disableExperimentalSEAWarning: true, useCodeCache: false, useSnapshot: false }, null, 2),
);
run(process.execPath, ['--experimental-sea-config', seaConfigPath]);
console.log(`[build-native] server blob: ${formatMB(fs.statSync(blobPath).size)}`);

const serverName = platform === 'win32' ? 'opus-server.exe' : 'opus-server';
const stagedServer = path.join(buildDir, serverName);
fs.copyFileSync(fs.realpathSync(process.execPath), stagedServer);
fs.chmodSync(stagedServer, 0o755);
const postjectPkg = JSON.parse(fs.readFileSync(path.join(root, 'node_modules', 'postject', 'package.json'), 'utf8'));
let postjectCli = typeof postjectPkg.bin === 'string' ? postjectPkg.bin : postjectPkg.bin?.postject;
if (typeof postjectCli !== 'string') postjectCli = 'dist/cli.js';
postjectCli = path.join(root, 'node_modules', 'postject', postjectCli);
run(process.execPath, [
  postjectCli,
  stagedServer,
  'NODE_SEA_BLOB',
  blobPath,
  '--sentinel-fuse',
  'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
]);
console.log(`[build-native] server executable: ${formatMB(fs.statSync(stagedServer).size)}`);
if (process.argv.includes('--server-only')) {
  console.log(`[build-native] --server-only: server is at ${stagedServer}`);
  process.exit(0);
}

// 3. Get the webview header (single header, MIT license, by webview/webview).
const WEBVIEW_VERSION = '0.12.0';
const webviewHeader = path.join(webviewDir, 'webview.h');
console.log(`[build-native] downloading webview.h ${WEBVIEW_VERSION}`);
const wvRes = await fetch(
  `https://raw.githubusercontent.com/webview/webview/${WEBVIEW_VERSION}/core/include/webview/webview.h`,
);
if (!wvRes.ok) throw new Error(`Could not download webview.h: HTTP ${wvRes.status}`);
fs.writeFileSync(webviewHeader, Buffer.from(await wvRes.arrayBuffer()));
// Keep the license with the source for clear attribution.
const licRes = await fetch(`https://raw.githubusercontent.com/webview/webview/${WEBVIEW_VERSION}/LICENSE`);
if (licRes.ok) fs.writeFileSync(path.join(webviewDir, 'WEBVIEW-LICENSE.txt'), await licRes.text());

// On Windows, also get the WebView2 SDK headers (WebView2.h) from the Microsoft NuGet package.
// webview.h needs them. Its built-in loader means no .lib or DLL is needed.
if (platform === 'win32') {
  const WEBVIEW2_VERSION = '1.0.1150.38';
  console.log(`[build-native] downloading WebView2 SDK headers ${WEBVIEW2_VERSION}`);
  const wv2Res = await fetch(`https://nuget.org/api/v2/package/Microsoft.Web.WebView2/${WEBVIEW2_VERSION}`);
  if (!wv2Res.ok) throw new Error(`Could not download the WebView2 SDK: HTTP ${wv2Res.status}`);
  const wv2Pkg = path.join(buildDir, 'webview2.zip');
  fs.writeFileSync(wv2Pkg, Buffer.from(await wv2Res.arrayBuffer()));
  const wv2Dir = path.join(buildDir, 'webview2');
  rmrf(wv2Dir);
  fs.mkdirSync(wv2Dir, { recursive: true });
  // Extract the package with tar.exe (bsdtar, included in Windows). It can read .zip files.
  const tarExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  run(fs.existsSync(tarExe) ? tarExe : 'tar', ['-xf', wv2Pkg, '-C', wv2Dir]);
  const wv2Include = path.join(wv2Dir, 'build', 'native', 'include');
  if (!fs.existsSync(path.join(wv2Include, 'WebView2.h'))) {
    throw new Error('The WebView2 SDK package does not contain WebView2.h.');
  }
  for (const entry of fs.readdirSync(wv2Include)) {
    fs.copyFileSync(path.join(wv2Include, entry), path.join(webviewDir, entry));
  }
  rmrf(wv2Pkg);
}

// 4. Build the native window with CMake.
run('cmake', ['-S', nativeSrcDir, '-B', cmakeDir, '-DCMAKE_BUILD_TYPE=Release']);
run('cmake', ['--build', cmakeDir, '--config', 'Release']);
const exeName = platform === 'win32' ? 'OpusShell.exe' : 'OpusShell';
const builtWindow = findFile(cmakeDir, exeName);
if (!builtWindow) throw new Error(`CMake did not produce ${exeName}.`);
console.log(`[build-native] window app: ${path.relative(root, builtWindow)}`);

// 5. Stage the app folder.
const folderName = platform === 'linux' ? 'OpusShell-desktop-linux-x64' : 'OpusShell-desktop-win32-x64';
const stageDir = path.join(outDir, folderName);
fs.mkdirSync(stageDir, { recursive: true });
fs.copyFileSync(builtWindow, path.join(stageDir, exeName));
fs.chmodSync(path.join(stageDir, exeName), 0o755);
fs.copyFileSync(stagedServer, path.join(stageDir, serverName));
fs.chmodSync(path.join(stageDir, serverName), 0o755);

const archives = [];
if (platform === 'linux') {
  const iconSrc = path.join(root, 'packaging', 'desktop', 'icon.png');
  fs.copyFileSync(iconSrc, path.join(stageDir, 'opus-shell.png'));
  fs.writeFileSync(path.join(stageDir, 'install.sh'), LINUX_INSTALL, 'utf8');
  fs.chmodSync(path.join(stageDir, 'install.sh'), 0o755);

  // Debian package (.deb): app menu entry (Start menu), icon, /usr/bin symlink.
  const debStage = path.join(buildDir, 'deb');
  const optDir = path.join(debStage, 'opt', 'opus-shell');
  fs.mkdirSync(optDir, { recursive: true });
  fs.copyFileSync(path.join(stageDir, 'OpusShell'), path.join(optDir, 'OpusShell'));
  fs.copyFileSync(path.join(stageDir, 'opus-server'), path.join(optDir, 'opus-server'));
  fs.chmodSync(path.join(optDir, 'OpusShell'), 0o755);
  fs.chmodSync(path.join(optDir, 'opus-server'), 0o755);
  fs.mkdirSync(path.join(debStage, 'usr', 'bin'), { recursive: true });
  fs.symlinkSync('/opt/opus-shell/OpusShell', path.join(debStage, 'usr', 'bin', 'opus-shell'));
  const appsDir = path.join(debStage, 'usr', 'share', 'applications');
  fs.mkdirSync(appsDir, { recursive: true });
  fs.writeFileSync(path.join(appsDir, 'opus-shell.desktop'), DESKTOP_ENTRY, 'utf8');
  const iconDir = path.join(debStage, 'usr', 'share', 'icons', 'hicolor', '512x512', 'apps');
  fs.mkdirSync(iconDir, { recursive: true });
  fs.copyFileSync(iconSrc, path.join(iconDir, 'opus-shell.png'));
  const debianDir = path.join(debStage, 'DEBIAN');
  fs.mkdirSync(debianDir, { recursive: true });
  const sizeKb = Math.ceil(folderSize(debStage) / 1024);
  fs.writeFileSync(
    path.join(debianDir, 'control'),
    DEB_CONTROL.replace('@VERSION@', VERSION).replace('@SIZE@', String(sizeKb)),
    'utf8',
  );
  fs.writeFileSync(path.join(debianDir, 'postinst'), DEB_POSTINST, 'utf8');
  fs.chmodSync(path.join(debianDir, 'postinst'), 0o755);
  const debFile = path.join(outDir, `opus-shell_${VERSION}_amd64.deb`);
  run('dpkg-deb', ['--root-owner-group', '--build', debStage, debFile]);
  console.log(`[build-native] deb: ${path.basename(debFile)} (${formatMB(fs.statSync(debFile).size)})`);
  archives.push(debFile);

  const tarFile = path.join(outDir, `${folderName}.tar.gz`);
  run('tar', ['-czf', tarFile, '-C', outDir, folderName]);
  archives.push(tarFile);
} else {
  fs.writeFileSync(path.join(stageDir, 'Install OpusShell.cmd'), WIN_INSTALL_SCRIPT.replace(/\r?\n/g, '\r\n'), 'utf8');
  const zipFile = path.join(outDir, `${folderName}.zip`);
  const ps = spawnSync(
    'powershell',
    ['-NoProfile', '-Command', `Compress-Archive -Path "${stageDir}" -DestinationPath "${zipFile}" -Force`],
    { stdio: 'inherit' },
  );
  if (ps.status !== 0) throw new Error(`Compress-Archive failed with exit code ${ps.status}`);
  archives.push(zipFile);
  console.log(`[build-native] zip: ${path.basename(zipFile)} (${formatMB(fs.statSync(zipFile).size)})`);
}

// 6. Checksums (one file per platform, so the two build jobs do not overwrite each other).
const sums = archives.map((file) => `${sha256(file)}  ${path.basename(file)}`);
fs.writeFileSync(path.join(outDir, `SHA256SUMS-native-${platform}.txt`), sums.join('\n') + '\n');
console.log(`[build-native] done. Output is in ${path.relative(root, outDir)}/.`);

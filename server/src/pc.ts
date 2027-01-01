// PC tools: let the AI read and write files and run commands on the computer
// that runs the Opus Shell server. Every path must stay inside the workspace.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

export interface ToolStep {
  name: string;
  args: string;
  ok: boolean;
  output: string;
  durationMs?: number;
}

export interface ToolDef {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export const PC_TOOL_DEFS: ToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: 'List files and folders in a folder inside the workspace. Paths are relative to the workspace folder.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Folder path relative to the workspace. Use "." or leave empty for the workspace root.' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a text file inside the workspace. Returns numbered lines.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path relative to the workspace.' },
          start_line: { type: 'number', description: 'First line to read (1-based). Optional.' },
          end_line: { type: 'number', description: 'Last line to read (1-based). Optional.' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create or replace a text file inside the workspace. Parent folders are created.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path relative to the workspace.' },
          content: { type: 'string', description: 'Full new file content.' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_command',
      description: 'Run a shell command on the user computer. The current folder is the workspace (or the given folder inside it). Use cmd.exe on Windows and /bin/sh on Linux.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Shell command to run.' },
          cwd: { type: 'string', description: 'Working folder relative to the workspace. Optional.' },
          timeout_seconds: { type: 'number', description: 'Timeout in seconds. Default 30, maximum 120.' },
        },
        required: ['command'],
      },
    },
  },
];

function clip(text: string, max = 20000): string {
  if (text.length <= max) return text;
  return text.slice(0, max) + `\n… (truncated, ${text.length - max} more characters)`;
}

function inside(root: string, target: string): boolean {
  return target === root || target.startsWith(root + path.sep);
}

function resolveInside(root: string, rel: unknown): string {
  const raw = typeof rel === 'string' ? rel.trim() : '';
  const base = path.resolve(root);
  const target = raw ? (path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(base, raw)) : base;
  if (!inside(base, target)) {
    throw new Error(`Path is outside the workspace folder: ${raw || '.'}`);
  }
  return target;
}

function parseArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function argText(args: Record<string, unknown>): string {
  const keys = ['path', 'command', 'cwd', 'start_line', 'end_line'];
  const parts: string[] = [];
  for (const key of keys) {
    const value = args[key];
    if (value === undefined || value === null || value === '') continue;
    parts.push(`${key}=${typeof value === 'number' ? Math.round(value) : String(value)}`);
  }
  if (args.content !== undefined) parts.push(`content=${String(args.content).length} chars`);
  const text = parts.join(' ').replace(/\s+/g, ' ').trim();
  return text.length > 200 ? text.slice(0, 199) + '…' : text || '{}';
}

function ensureWorkspace(workspace: string): string {
  const root = path.resolve(workspace);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(root);
  } catch {
    throw new Error(`The workspace folder does not exist: ${root}`);
  }
  if (!stat.isDirectory()) throw new Error(`The workspace path is not a folder: ${root}`);
  return fs.realpathSync(root);
}

function checkSymlink(root: string, target: string): void {
  // If the path exists, follow links and make sure the real path is still inside the workspace.
  let probe = target;
  while (probe && probe !== path.dirname(probe)) {
    if (fs.existsSync(probe)) {
      const real = fs.realpathSync(probe);
      if (!inside(root, real)) throw new Error('That path links outside the workspace folder.');
      return;
    }
    probe = path.dirname(probe);
  }
}

async function doListFiles(root: string, args: Record<string, unknown>): Promise<string> {
  const dir = resolveInside(root, args.path ?? '');
  checkSymlink(root, dir);
  const stat = fs.statSync(dir);
  if (!stat.isDirectory()) throw new Error(`Not a folder: ${args.path}`);
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  const shown = entries.slice(0, 200);
  const lines = shown.map((e) => {
    if (e.isDirectory()) return `${e.name}/`;
    try {
      const size = fs.statSync(path.join(dir, e.name)).size;
      return `${e.name} (${size} bytes)`;
    } catch {
      return e.name;
    }
  });
  if (entries.length > shown.length) lines.push(`… and ${entries.length - shown.length} more`);
  return lines.length ? lines.join('\n') : '(empty folder)';
}

function doReadFile(root: string, args: Record<string, unknown>): string {
  const rawPath = typeof args.path === 'string' ? args.path : '';
  if (!rawPath.trim()) throw new Error('path is required.');
  const file = resolveInside(root, rawPath);
  checkSymlink(root, file);
  const stat = fs.statSync(file);
  if (!stat.isFile()) throw new Error(`Not a file: ${rawPath}`);
  if (stat.size > 2 * 1024 * 1024) throw new Error(`File is too large to read (${stat.size} bytes, limit 2 MB).`);
  const buf = fs.readFileSync(file);
  if (buf.includes(0)) throw new Error('This is a binary file and cannot be read as text.');
  const lines = buf.toString('utf8').split(/\r?\n/);
  const startRaw = Number(args.start_line);
  const endRaw = Number(args.end_line);
  const start = Number.isFinite(startRaw) && startRaw > 0 ? Math.floor(startRaw) : 1;
  const endDefault = Math.min(lines.length, start + 399);
  const end = Number.isFinite(endRaw) && endRaw > 0 ? Math.min(lines.length, Math.floor(endRaw)) : endDefault;
  const out: string[] = [];
  let total = 0;
  for (let i = start; i <= end && i <= lines.length; i++) {
    const line = `${String(i).padStart(5, ' ')}  ${lines[i - 1]}`;
    total += line.length + 1;
    if (total > 40000) {
      out.push(`… stopped at line ${i - 1} (limit reached)`);
      break;
    }
    out.push(line);
  }
  const header = `File: ${rawPath} (${lines.length} lines, ${stat.size} bytes). Showing lines ${start}-${Math.min(end, lines.length)}.\n`;
  return header + out.join('\n');
}

function doWriteFile(root: string, args: Record<string, unknown>): string {
  const rawPath = typeof args.path === 'string' ? args.path : '';
  if (!rawPath.trim()) throw new Error('path is required.');
  const content = typeof args.content === 'string' ? args.content : '';
  if (content.length > 400000) throw new Error('The file content is too large (limit 400,000 characters).');
  const file = resolveInside(root, rawPath);
  checkSymlink(root, path.dirname(file));
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) throw new Error(`That path is a folder: ${rawPath}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
  return `Wrote ${Buffer.byteLength(content, 'utf8')} bytes to ${rawPath}.`;
}

function doRunCommand(root: string, args: Record<string, unknown>): Promise<string> {
  const command = typeof args.command === 'string' ? args.command.trim() : '';
  if (!command) return Promise.reject(new Error('command is required.'));
  const cwd = resolveInside(root, typeof args.cwd === 'string' ? args.cwd : '');
  checkSymlink(root, cwd);
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) throw new Error('The working folder does not exist.');
  const timeoutRaw = Number(args.timeout_seconds);
  const timeoutSec = Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? Math.min(120, Math.max(1, timeoutRaw)) : 30;
  const isWin = process.platform === 'win32';
  return new Promise((resolve) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      env: { ...process.env },
      windowsHide: true,
      detached: !isWin,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let done = false;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (isWin && child.pid) {
          spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        } else if (child.pid) {
          process.kill(-child.pid, 'SIGKILL');
        }
      } catch {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
    }, timeoutSec * 1000);
    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < 40000) stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 40000) stderr += chunk.toString('utf8');
    });
    const finish = (code: number | null, extra?: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const parts: string[] = [`exit code: ${code === null ? 'none' : code}${timedOut ? ` (timed out after ${timeoutSec}s)` : ''}`];
      if (extra) parts.push(extra);
      parts.push('--- stdout ---');
      parts.push(clip(stdout.trim() || '(empty)'));
      parts.push('--- stderr ---');
      parts.push(clip(stderr.trim() || '(empty)'));
      resolve(parts.join('\n'));
    };
    child.on('error', (err) => finish(null, `error: ${err.message}`));
    child.on('close', (code) => finish(code));
  });
}

export function deniedToolStep(name: string, rawArgs: unknown): ToolStep {
  const args = parseArgs(rawArgs);
  return { name, args: argText(args), ok: false, output: 'The user denied this action.', durationMs: 0 };
}

export async function executePcTool(name: string, rawArgs: unknown, workspace: string): Promise<ToolStep> {
  const started = Date.now();
  const args = parseArgs(rawArgs);
  const summary = argText(args);
  try {
    const root = ensureWorkspace(workspace);
    let output: string;
    if (name === 'list_files') output = await doListFiles(root, args);
    else if (name === 'read_file') output = doReadFile(root, args);
    else if (name === 'write_file') output = doWriteFile(root, args);
    else if (name === 'run_command') output = await doRunCommand(root, args);
    else throw new Error(`Unknown tool: ${name}`);
    return { name, args: summary, ok: true, output: clip(output), durationMs: Date.now() - started };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { name, args: summary, ok: false, output: message, durationMs: Date.now() - started };
  }
}

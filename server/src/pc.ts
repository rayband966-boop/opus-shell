import fs from 'node:fs/promises';
import path from 'node:path';
import type { ToolStep } from './types';

/** A tool the AI may call when PC access is enabled. */
export interface PcToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, { type: string; description: string }>;
    required?: string[];
  };
}

export const PC_TOOLS: PcToolDefinition[] = [
  {
    name: 'pc_read_file',
    description: 'Read a text file from the PC workspace.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path relative to the workspace root, or absolute inside it.' },
        maxBytes: { type: 'number', description: 'Maximum bytes to return. Default 200000.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'pc_list_dir',
    description: 'List the files and folders in a directory in the workspace.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path relative to the workspace root, or "." for the root.' },
      },
    },
  },
  {
    name: 'pc_write_file',
    description: 'Write text to a file in the workspace, creating folders as needed.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path relative to the workspace root.' },
        content: { type: 'string', description: 'Full file content to write.' },
        append: { type: 'boolean', description: 'Append instead of replacing. Default false.' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'pc_run_command',
    description: 'Run a shell command in the workspace folder and return its output.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Command to run.' },
        timeoutMs: { type: 'number', description: 'Maximum runtime in milliseconds. Default 30000, max 120000.' },
      },
      required: ['command'],
    },
  },
];

export interface PcToolContext {
  workspace: string;
  signal?: AbortSignal;
}

function safePath(workspace: string, input: unknown): string {
  const root = path.resolve(workspace);
  const rel = typeof input === 'string' ? input.trim() : '';
  if (!rel) throw new Error('path is required');
  const target = path.resolve(root, rel);
  const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep;
  if (target !== root && !target.startsWith(rootWithSep)) {
    throw new Error('path escapes the workspace');
  }
  return target;
}

function shell(): string {
  if (process.platform === 'win32') return process.env.ComSpec || 'cmd.exe';
  return process.env.SHELL || '/bin/sh';
}

export async function runPcTool(
  name: string,
  rawArgs: Record<string, unknown>,
  ctx: PcToolContext,
): Promise<{ ok: boolean; output: string }> {
  try {
    if (name === 'pc_read_file') {
      const target = safePath(ctx.workspace, rawArgs.path);
      const stat = await fs.stat(target);
      if (stat.isDirectory()) throw new Error('path is a directory');
      const maxBytes = Math.min(Math.max(1, Number(rawArgs.maxBytes) || 200_000), 1_000_000);
      const buf = await fs.readFile(target);
      const slice = buf.subarray(0, maxBytes);
      const text = slice.toString('utf8');
      const truncated = buf.length > maxBytes ? `\n\n[truncated: ${buf.length - maxBytes} bytes omitted]` : '';
      return { ok: true, output: text + truncated };
    }
    if (name === 'pc_list_dir') {
      const target = safePath(ctx.workspace, rawArgs.path ?? '.');
      const entries = await fs.readdir(target, { withFileTypes: true });
      const lines = entries
        .map((e) => `${e.isDirectory() ? 'd' : 'f'}  ${e.name}`)
        .sort();
      return { ok: true, output: lines.join('\n') || '(empty)' };
    }
    if (name === 'pc_write_file') {
      const target = safePath(ctx.workspace, rawArgs.path);
      const content = String(rawArgs.content ?? '');
      await fs.mkdir(path.dirname(target), { recursive: true });
      if (rawArgs.append === true) {
        await fs.appendFile(target, content, 'utf8');
      } else {
        await fs.writeFile(target, content, 'utf8');
      }
      return { ok: true, output: `wrote ${Buffer.byteLength(content, 'utf8')} bytes to ${path.relative(ctx.workspace, target)}` };
    }
    if (name === 'pc_run_command') {
      const command = String(rawArgs.command ?? '').trim();
      if (!command) throw new Error('command is required');
      const timeoutMs = Math.min(Math.max(1000, Number(rawArgs.timeoutMs) || 30_000), 120_000);
      const { spawn } = await import('node:child_process');
      return await new Promise((resolve) => {
        let stdout = '';
        let stderr = '';
        let finished = false;
        const proc = spawn(command, {
          cwd: ctx.workspace,
          shell: true,
          env: process.env,
        });
        const timer = setTimeout(() => {
          if (!finished) {
            try {
              proc.kill('SIGKILL');
            } catch {
              // already dead
            }
            finished = true;
            resolve({ ok: false, output: `timed out after ${timeoutMs}ms\n${stdout}\n${stderr}`.trim() });
          }
        }, timeoutMs);
        proc.stdout?.on('data', (d) => (stdout += d.toString()));
        proc.stderr?.on('data', (d) => (stderr += d.toString()));
        proc.on('error', (err) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          resolve({ ok: false, output: String(err) });
        });
        proc.on('close', (code) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          const out = [stdout, stderr].filter(Boolean).join('\n--- stderr ---\n');
          resolve({ ok: code === 0, output: `exit ${code}\n${out}`.trim() });
        });
        if (ctx.signal) {
          ctx.signal.addEventListener('abort', () => {
            try {
              proc.kill('SIGKILL');
            } catch {
              // already dead
            }
          }, { once: true });
        }
      });
    }
    throw new Error(`unknown tool: ${name}`);
  } catch (err) {
    return { ok: false, output: err instanceof Error ? err.message : String(err) };
  }
}

export function toToolStep(name: string, args: Record<string, unknown>, result: { ok: boolean; output: string }, durationMs: number): ToolStep {
  return {
    name,
    args: JSON.stringify(args),
    ok: result.ok,
    output: result.output,
    durationMs,
  };
}

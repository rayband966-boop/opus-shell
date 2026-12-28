// OpenRouter sign-in with OAuth PKCE for the desktop app.
// The user signs in to their own OpenRouter account in the browser. OpenRouter
// redirects back to a short-lived local callback, and the app exchanges the
// code for an API key for that user. No shared key is stored in the app.
// Flow: https://openrouter.ai/docs/guides/overview/auth/oauth
import http from 'node:http';
import crypto from 'node:crypto';

export interface OpenRouterLoginOptions {
  /** Opens the sign-in page in the user's normal browser. */
  openExternal: (url: string) => void | Promise<void>;
  /** Test-only overrides. */
  authBaseUrl?: string;
  exchangeUrl?: string;
  timeoutMs?: number;
}

export type OpenRouterLoginResult =
  | { ok: true; key: string }
  | { ok: false; cancelled?: boolean; message: string };

const DEFAULT_AUTH_URL = 'https://openrouter.ai/auth';
const DEFAULT_EXCHANGE_URL = 'https://openrouter.ai/api/v1/auth/keys';
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;

function page(title: string, body: string): string {
  return (
    '<!doctype html><html><head><meta charset="utf-8"><title>' +
    title +
    '</title><style>' +
    'body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:#F6F2EC;color:#2A2420;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}' +
    'main{max-width:460px;padding:32px;background:#fff;border-radius:16px;box-shadow:0 8px 30px rgba(0,0,0,.08);text-align:center}' +
    'h1{font-size:20px;margin:0 0 12px}p{line-height:1.55;color:#6B625B;margin:0}' +
    '</style></head><body><main><h1>' +
    title +
    '</h1><p>' +
    body +
    '</p></main></body></html>'
  );
}

function sendPage(res: http.ServerResponse, status: number, title: string, body: string): void {
  if (res.writableEnded) return;
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(page(title, body));
}

export async function runOpenRouterLogin(options: OpenRouterLoginOptions): Promise<OpenRouterLoginResult> {
  const authBaseUrl = options.authBaseUrl ?? DEFAULT_AUTH_URL;
  const exchangeUrl = options.exchangeUrl ?? DEFAULT_EXCHANGE_URL;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  // PKCE: only this app holds the verifier. A stolen code cannot be exchanged without it.
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const state = crypto.randomBytes(16).toString('base64url');

  let resolveCode: (result: { code: string } | { cancelled: true } | null) => void = () => {};
  const codePromise = new Promise<{ code: string } | { cancelled: true } | null>((resolve) => {
    resolveCode = resolve;
  });
  let settled = false;
  const finish = (result: { code: string } | { cancelled: true } | null): void => {
    if (settled) return;
    settled = true;
    resolveCode(result);
  };

  const onRequest = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    let url: URL;
    try {
      url = new URL(req.url || '/', 'http://localhost');
    } catch {
      sendPage(res, 400, 'Sign-in link is not valid', 'Please try again in Opus Shell.');
      return;
    }
    if (url.pathname !== '/callback') {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    if (url.searchParams.get('error')) {
      sendPage(res, 200, 'OpenRouter sign-in was not completed', 'You can close this tab and return to Opus Shell.');
      finish({ cancelled: true });
      return;
    }
    const returnedState = url.searchParams.get('state');
    if (returnedState && returnedState !== state) {
      sendPage(res, 400, 'OpenRouter sign-in failed', 'The sign-in response did not match this request. Please try again in Opus Shell.');
      finish(null);
      return;
    }
    const code = url.searchParams.get('code');
    if (!code) {
      sendPage(res, 400, 'OpenRouter sign-in failed', 'OpenRouter did not send a sign-in code. Please try again in Opus Shell.');
      finish(null);
      return;
    }
    sendPage(res, 200, 'Opus Shell is connected to OpenRouter', 'You can close this tab and return to Opus Shell.');
    finish({ code });
  };

  // Listen on IPv4 loopback. Then try the same port on IPv6 loopback, because
  // some systems resolve "localhost" to ::1 first.
  const servers: http.Server[] = [http.createServer(onRequest)];
  try {
    await new Promise<void>((resolve, reject) => {
      servers[0].once('error', reject);
      servers[0].listen(0, '127.0.0.1', () => resolve());
    });
  } catch (err) {
    return {
      ok: false,
      message: `Could not start the sign-in listener: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  let timer: NodeJS.Timeout | undefined;
  try {
    const address = servers[0].address();
    if (!address || typeof address !== 'object') {
      return { ok: false, message: 'Could not start the sign-in listener.' };
    }
    const port = address.port;
    try {
      const v6 = http.createServer(onRequest);
      await new Promise<void>((resolve, reject) => {
        v6.once('error', reject);
        v6.listen(port, '::1', () => resolve());
      });
      servers.push(v6);
    } catch {
      // No IPv6 loopback here. The IPv4 listener is enough.
    }
    // The callback host is "localhost", as in the OpenRouter docs example.
    const callbackUrl = `http://localhost:${port}/callback`;
    const params = new URLSearchParams({
      callback_url: callbackUrl,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state,
      key_label: 'Opus Shell',
    });
    const authUrl = `${authBaseUrl}?${params.toString()}`;

    try {
      await options.openExternal(authUrl);
    } catch (err) {
      return {
        ok: false,
        message: `Could not open your web browser for OpenRouter sign-in: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
    });
    const outcome = await Promise.race([codePromise, timeout]);
    if (outcome === 'timeout') {
      return { ok: false, message: 'OpenRouter sign-in timed out. Click the sign-in button again to try again.' };
    }
    if (!outcome || 'cancelled' in outcome) {
      return { ok: false, cancelled: true, message: 'OpenRouter sign-in was not completed.' };
    }

    let res: Response;
    try {
      res = await fetch(exchangeUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          code: outcome.code,
          code_verifier: verifier,
          code_challenge_method: 'S256',
        }),
        signal: AbortSignal.timeout(15000),
      });
    } catch (err) {
      const timedOut = err instanceof Error && err.name === 'TimeoutError';
      return {
        ok: false,
        message: timedOut
          ? 'OpenRouter did not answer the sign-in exchange in time. Please try again.'
          : 'Could not reach OpenRouter to finish the sign-in. Check your internet connection and try again.',
      };
    }

    const data: any = await res.json().catch(() => null);
    const key = typeof data?.key === 'string' ? data.key.trim() : '';
    if (!res.ok || !key) {
      const detail =
        typeof data?.error?.message === 'string'
          ? data.error.message
          : typeof data?.message === 'string'
            ? data.message
            : '';
      const reason = res.status === 403 ? 'The sign-in code was refused or has expired.' : `OpenRouter returned HTTP ${res.status}.`;
      return { ok: false, message: `${reason} Please try again.${detail ? ` (${detail.slice(0, 200)})` : ''}` };
    }
    return { ok: true, key };
  } finally {
    if (timer) clearTimeout(timer);
    for (const server of servers) {
      try {
        server.close();
        server.closeAllConnections?.();
      } catch {
        // already closed
      }
    }
  }
}

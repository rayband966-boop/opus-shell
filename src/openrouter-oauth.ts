// OpenRouter "Connect in 1 click" login with OAuth PKCE.
// Every step runs in the browser: no server, proxy or app API key is involved.
// OpenRouter gives each user their own personal API key at the end.

const AUTH_URL = 'https://openrouter.ai/auth';
const EXCHANGE_URL = 'https://openrouter.ai/api/v1/auth/keys';
const VERIFIER_KEY = 'opus.openrouter.pkce.verifier';
const RETURN_HASH_KEY = 'opus.openrouter.pkce.returnHash';
const LOCAL_KEY = 'opus.openrouter.key';

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

// SHA-256 for webviews where crypto.subtle is not available (for example a custom app scheme).
function sha256Bytes(data: Uint8Array): Uint8Array {
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const len = data.length;
  const total = ((len + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(total);
  buf.set(data);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(total - 8, Math.floor((len * 8) / 0x100000000));
  view.setUint32(total - 4, (len * 8) >>> 0);

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  [h0, h1, h2, h3, h4, h5, h6, h7].forEach((v, i) => outView.setUint32(i * 4, v));
  return out;
}

export async function createCodeChallenge(verifier: string): Promise<string> {
  const data = new TextEncoder().encode(verifier);
  const subtle = globalThis.crypto?.subtle;
  if (subtle?.digest) {
    const hash = new Uint8Array(await subtle.digest('SHA-256', data));
    return toBase64Url(hash);
  }
  return toBase64Url(sha256Bytes(data));
}

export function newCodeVerifier(): string {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

export function openRouterCallbackUrl(): string {
  return window.location.origin + window.location.pathname;
}

function readStored(key: string): string | null {
  try {
    return sessionStorage.getItem(key) ?? localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string): void {
  try {
    sessionStorage.setItem(key, value);
  } catch {
    /* storage may be disabled */
  }
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage may be disabled */
  }
}

function removeStored(key: string): void {
  try {
    sessionStorage.removeItem(key);
  } catch {
    /* ignore */
  }
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

export function hasPendingOpenRouterAuth(): boolean {
  return Boolean(readStored(VERIFIER_KEY));
}

// Step 1: make the PKCE pair, keep the verifier, and send the user to OpenRouter.
export async function startOpenRouterAuth(): Promise<void> {
  const verifier = newCodeVerifier();
  const challenge = await createCodeChallenge(verifier);
  writeStored(VERIFIER_KEY, verifier);
  // Come back to the same page (for example Settings) after the redirect.
  writeStored(RETURN_HASH_KEY, window.location.hash || '#/settings');
  const url = new URL(AUTH_URL);
  url.searchParams.set('callback_url', openRouterCallbackUrl());
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  window.location.assign(url.toString());
}

function cleanCallbackUrl(): void {
  try {
    const clean = window.location.pathname + window.location.hash;
    window.history.replaceState(null, '', clean);
  } catch {
    /* keep the URL as it is */
  }
}

export type OpenRouterCallbackResult = { key: string } | { error: string } | null;

// Step 2: on the way back with ?code=..., trade the code for a personal API key.
// Returns null when the URL is not the end of an OpenRouter sign-in.
export async function consumeOpenRouterCallback(): Promise<OpenRouterCallbackResult> {
  const params = new URLSearchParams(window.location.search);
  const code = params.get('code');
  const oauthError = params.get('error') || params.get('error_description');
  if (!code && !oauthError) return null;
  const verifier = readStored(VERIFIER_KEY);
  if (!verifier) return null;

  removeStored(VERIFIER_KEY);
  cleanCallbackUrl();
  if (!code) {
    removeStored(RETURN_HASH_KEY);
    return { error: 'OpenRouter sign-in was not completed.' };
  }

  let res: Response;
  try {
    res = await fetch(EXCHANGE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
    });
  } catch {
    removeStored(RETURN_HASH_KEY);
    return { error: 'Could not reach OpenRouter to finish the sign-in. Check the internet connection and try again.' };
  }
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  const key = typeof data?.key === 'string' ? data.key.trim() : '';
  if (!res.ok || !key) {
    removeStored(RETURN_HASH_KEY);
    const detail =
      typeof data?.error?.message === 'string'
        ? data.error.message
        : typeof data?.message === 'string'
          ? data.message
          : '';
    return {
      error: `OpenRouter did not accept the sign-in. Please try again.${detail ? ` (${String(detail).slice(0, 160)})` : ''}`,
    };
  }
  try {
    localStorage.setItem(LOCAL_KEY, key);
  } catch {
    /* storage may be disabled */
  }
  return { key };
}

// Take the hash to return to (for example #/settings) and clear it.
export function takeOpenRouterReturnHash(): string {
  const hash = readStored(RETURN_HASH_KEY) || '';
  removeStored(RETURN_HASH_KEY);
  return hash.startsWith('#/') ? hash : '';
}

// The personal key kept in this browser/device, if any.
export function getStoredOpenRouterKey(): string {
  try {
    return (localStorage.getItem(LOCAL_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function clearStoredOpenRouterKey(): void {
  try {
    localStorage.removeItem(LOCAL_KEY);
  } catch {
    /* ignore */
  }
}

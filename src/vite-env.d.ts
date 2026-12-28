/// <reference types="vite/client" />

import type { OpusDesktopBridge } from './types';

declare global {
  interface Window {
    /** Set by the desktop app's preload script. Undefined in a browser. */
    opusDesktop?: OpusDesktopBridge;
  }
}

export {};

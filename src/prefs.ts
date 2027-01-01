// Device comfort settings: text size, font, Return key, motion and reply details.
// They are saved in localStorage on this device and apply at once.

export type TextSize = 'small' | 'normal' | 'large' | 'xlarge';
export type PhoneFont = 'serif' | 'sans';
export type ReturnKeyMode = 'newline' | 'send';

export interface DevicePrefs {
  textSize: TextSize;
  font: PhoneFont;
  returnKey: ReturnKeyMode;
  reduceMotion: boolean;
  showMeta: boolean;
}

const STORAGE_KEY = 'opus.devicePrefs';

function isTouchDevice(): boolean {
  try {
    return window.matchMedia('(pointer: coarse)').matches;
  } catch {
    return false;
  }
}

export function defaultDevicePrefs(): DevicePrefs {
  return {
    textSize: 'normal',
    font: 'serif',
    returnKey: isTouchDevice() ? 'newline' : 'send',
    reduceMotion: false,
    showMeta: true,
  };
}

let current: DevicePrefs = defaultDevicePrefs();

export function getDevicePrefs(): DevicePrefs {
  return current;
}

export function applyDevicePrefs(prefs: DevicePrefs): void {
  current = prefs;
  const root = document.documentElement;
  root.dataset.textSize = prefs.textSize;
  root.dataset.phoneFont = prefs.font;
  root.dataset.returnKey = prefs.returnKey;
  root.dataset.reduceMotion = prefs.reduceMotion ? 'on' : 'off';
  root.dataset.showMeta = prefs.showMeta ? 'on' : 'off';
}

export function loadDevicePrefs(): DevicePrefs {
  const base = defaultDevicePrefs();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<DevicePrefs>;
    return {
      textSize:
        parsed.textSize === 'small' || parsed.textSize === 'large' || parsed.textSize === 'xlarge'
          ? parsed.textSize
          : 'normal',
      font: parsed.font === 'sans' ? 'sans' : 'serif',
      returnKey: parsed.returnKey === 'newline' || parsed.returnKey === 'send' ? parsed.returnKey : base.returnKey,
      reduceMotion: Boolean(parsed.reduceMotion),
      showMeta: parsed.showMeta === undefined ? true : Boolean(parsed.showMeta),
    };
  } catch {
    return base;
  }
}

export function saveDevicePrefs(prefs: DevicePrefs): void {
  applyDevicePrefs(prefs);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    /* storage may be disabled */
  }
}

export type ToastKind = 'info' | 'success' | 'error';

export interface ToastItem {
  id: string;
  message: string;
  kind: ToastKind;
}

type Listener = (item: ToastItem) => void;

let listener: Listener | null = null;

export function toast(message: string, kind: ToastKind = 'info'): void {
  listener?.({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, message, kind });
}

export function subscribeToasts(fn: Listener): () => void {
  listener = fn;
  return () => {
    if (listener === fn) listener = null;
  };
}

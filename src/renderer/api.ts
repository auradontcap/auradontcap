import type { InvokeResult } from '../shared/ipc';

declare global {
  interface Window {
    aura: {
      invoke: (channel: string, payload?: unknown) => Promise<InvokeResult>;
      on: (channel: string, cb: (payload: unknown) => void) => () => void;
    };
  }
}


export async function call<T>(channel: string, payload?: unknown): Promise<T> {
  if (!window.aura) throw new Error('Pont Electron indisponible (ouvrez l’application via Electron, pas dans un navigateur).');
  const r = await window.aura.invoke(channel, payload);
  if (!r.ok) throw new Error(r.error ?? 'Erreur inconnue');
  return r.data as T;
}

export const on = <T>(channel: string, cb: (p: T) => void): (() => void) =>
  window.aura ? window.aura.on(channel, (p) => cb(p as T)) : () => undefined;

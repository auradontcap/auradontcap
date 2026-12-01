import { contextBridge, ipcRenderer } from 'electron';
import { EVENT_CHANNELS, INVOKE_CHANNELS, type InvokeResult } from '../shared/ipc';

const invokeAllowed = new Set<string>(INVOKE_CHANNELS);
const eventAllowed = new Set<string>(EVENT_CHANNELS);

contextBridge.exposeInMainWorld('aura', {
  invoke: (channel: string, payload?: unknown): Promise<InvokeResult> => {
    if (!invokeAllowed.has(channel)) return Promise.resolve({ ok: false, error: `Canal refusé : ${channel}` });
    return ipcRenderer.invoke('aura:invoke', channel, payload);
  },
  on: (channel: string, cb: (payload: unknown) => void): (() => void) => {
    if (!eventAllowed.has(channel)) return () => undefined;
    const handler = (_e: unknown, payload: unknown) => cb(payload);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  },
});

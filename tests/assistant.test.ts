import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/main/core/logger';
import { Registry } from '../src/main/core/registry';
import { registerAssistantModule } from '../src/main/modules/assistant';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const mk = (ok = true) => {
  const dir = mkdtempSync(join(tmpdir(), 'aura-as-'));
  dirs.push(dir);
  const confirm = vi.fn(async () => ok);
  const exec = vi.fn(async () => ({ exitCode: 0, output: 'bonjour', timedOut: false, ms: 5 }));
  const openExternal = vi.fn(async () => undefined);
  const reg = new Registry({ logger: new Logger(join(dir, 'l')), paths: { data: dir }, emit: () => undefined, confirm });
  registerAssistantModule(reg, { exec, openExternal });
  return { reg, confirm, exec, openExternal };
};
type R = { ok: boolean; data?: any; error?: string };

describe('pilotage du PC par l’assistant', () => {
  it('exécute après confirmation, avec le texte exact dans la boîte de dialogue', async () => {
    const { reg, confirm, exec } = mk();
    const r = (await reg.invoke('assist:exec:run', { script: 'Get-Date', reason: 'heure' })) as R;
    expect(r.data).toMatchObject({ refused: false, output: 'bonjour' });
    expect(exec).toHaveBeenCalledWith('Get-Date');
    expect(JSON.stringify(confirm.mock.calls[0])).toContain('Get-Date');
  });
  it('rien ne s’exécute si l’utilisateur refuse', async () => {
    const { reg, exec } = mk(false);
    const r = (await reg.invoke('assist:exec:run', { script: 'Remove-Item "$env:TEMP\\a.txt"' })) as R;
    expect(r.data).toEqual({ refused: true });
    expect(exec).not.toHaveBeenCalled();
  });
  it('refuse les commandes interdites même si l’interface les envoie, sans même demander', async () => {
    const { reg, exec, confirm } = mk();
    for (const script of ['Set-MpPreference -DisableRealtimeMonitoring $true', 'netsh advfirewall set allprofiles state off', 'iex "calc"']) {
      const r = (await reg.invoke('assist:exec:run', { script })) as R;
      expect(r.ok).toBe(false);
    }
    expect(exec).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });
  it('ouvre un salon Discord après confirmation, refuse les autres schémas', async () => {
    const { reg, openExternal } = mk();
    const url = 'discord://-/channels/123456789012345678/987654321098765432';
    expect(((await reg.invoke('assist:open:url', { url })) as R).data).toBe(true);
    expect(openExternal).toHaveBeenCalledWith(url);
    expect(((await reg.invoke('assist:open:url', { url: 'file:///C:/Windows/notepad.exe' })) as R).ok).toBe(false);
    expect(openExternal).toHaveBeenCalledTimes(1);
  });
});

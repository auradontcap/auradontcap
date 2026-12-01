import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Logger } from '../src/main/core/logger';
import { Registry } from '../src/main/core/registry';
import { registerWinMgrModule } from '../src/main/modules/winmgr';
import { parsePowerPlans } from '../src/main/modules/winmgr/power';
import * as S from '../src/main/modules/winmgr/scripts';

describe('winmgr', () => {
  let dir: string;
  let reg: Registry;
  let confirmAnswer = true;
  const calls: { script: string; env: Record<string, string> }[] = [];
  const opened: string[] = [];
  const pcCalls: string[][] = [];
  let active = '381b4222-f694-41f0-9685-ff5bb260df2e';
  const LIST = (a: string) => `Schémas d'alimentation existants\n  GUID du mode : 381b4222-f694-41f0-9685-ff5bb260df2e  (Utilisation normale)${a.startsWith('381b') ? ' *' : ''}\n  GUID du mode : 8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c  (Performances élevées)${a.startsWith('8c5e') ? ' *' : ''}\n`;
  const call = async (ch: string, p?: unknown) => (await reg.invoke(ch, p)) as { ok: boolean; data: any; error?: string };

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'aura-win-'));
    reg = new Registry({ logger: new Logger(join(dir, 'logs')), paths: { data: dir }, emit: () => undefined, confirm: async () => confirmAnswer });
    registerWinMgrModule(reg, {
      openUri: (u) => void opened.push(u),
      powercfg: async (args) => { pcCalls.push(args); if (args[0] === '/setactive') active = args[1]!; return LIST(active); },
      run: async (script, env) => {
        calls.push({ script, env });
        if (script === S.SERVICES_SCRIPT) return JSON.stringify([{ Name: 'Spooler', DisplayName: 'Print Spooler', State: 'Running', StartMode: 'Auto', Account: 'LocalSystem', Path: 'x' }, { Name: 'WinDefend', DisplayName: 'Defender', State: 'Running', StartMode: 'Auto' }]);
        if (script === S.SERVICE_ACTION_SCRIPT) return JSON.stringify({ Name: env.AURA_SVC, State: 'Stopped' });
        if (script === S.APPS_SCRIPT) return JSON.stringify({ name: 'Git', version: '2.0', publisher: 'x', installDate: '20240101', sizeKB: 20480 });
        if (script === S.HOTFIX_SCRIPT) return '';
        if (script === S.DEVICES_SCRIPT) return JSON.stringify([{ name: 'Logitech G Pro', class: 'Mouse', status: 'OK', manufacturer: 'Logitech' }]);
        if (script === S.DISK_HEALTH_SCRIPT) return JSON.stringify({ name: 'Samsung 990', media: 'SSD', bus: 'NVMe', sizeGB: 1000, health: 'Healthy', status: 'OK', tempC: 41, wear: null, powerOnHours: 1200, readErrors: 0, writeErrors: null });
        if (script === S.RESTORE_POINTS_SCRIPT) throw new Error('Accès refusé');
        return '[]';
      },
    });
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('liste les services et marque les protégés', async () => {
    const r = (await call('win:services')).data;
    expect(r.find((s: any) => s.name === 'Spooler').protected).toBe(false);
    expect(r.find((s: any) => s.name === 'WinDefend').protected).toBe(true);
  });
  it('accepte un objet unique ou une liste vide', async () => {
    expect((await call('win:apps')).data).toEqual([{ name: 'Git', version: '2.0', publisher: 'x', installDate: '20240101', sizeMB: 20 }]);
    expect((await call('win:hotfixes')).data).toEqual([]);
  });
  it('arrête un service après confirmation, via variables d’environnement', async () => {
    const r = await call('win:service:action', { name: 'Spooler', action: 'stop' });
    expect(r.data.State).toBe('Stopped');
    const c = calls.at(-1)!;
    expect(c.env).toEqual({ AURA_SVC: 'Spooler', AURA_ACTION: 'stop' });
    expect(c.script).toBe(S.SERVICE_ACTION_SCRIPT);
  });
  it('ne fait rien si l’utilisateur refuse', async () => {
    confirmAnswer = false;
    const n = calls.length;
    expect((await call('win:service:action', { name: 'Spooler', action: 'disabled' })).data).toBeNull();
    expect(calls.length).toBe(n);
    confirmAnswer = true;
  });
  it('refuse d’arrêter/désactiver Defender, le pare-feu et le cœur de Windows', async () => {
    for (const name of ['WinDefend', 'mpssvc', 'windefend', 'RpcSs'])
      for (const action of ['stop', 'restart', 'disabled', 'manual'] as const) {
        const n = calls.length;
        const r = await call('win:service:action', { name, action });
        expect(r.ok).toBe(false);
        expect(r.error).toMatch(/protégé/);
        expect(calls.length).toBe(n);
      }
  });
  it('rejette les noms de service et actions non valides (injection)', async () => {
    for (const name of ['a; calc', "x' -or 1", 'a b', '', '../x']) expect((await call('win:service:action', { name, action: 'stop' })).ok).toBe(false);
    expect((await call('win:service:action', { name: 'Spooler', action: 'delete' })).ok).toBe(false);
  });
  it('santé des disques : valeurs absentes = null (jamais inventées)', async () => {
    const d = (await call('win:disks')).data[0];
    expect(d).toMatchObject({ health: 'Healthy', tempC: 41, wear: null, writeErrors: null, readErrors: 0 });
  });
  it('points de restauration : l’échec (droits) est rapporté tel quel', async () => {
    const r = (await call('win:restorePoints')).data;
    expect(r.points).toEqual([]);
    expect(r.error).toMatch(/refusé/);
  });
  it('modes d’alimentation : lecture localisée, changement confirmé, GUID contrôlé', async () => {
    expect(parsePowerPlans(LIST(active)).map((p) => [p.name, p.active])).toEqual([['Utilisation normale', true], ['Performances élevées', false]]);
    const r = (await call('win:power:set', { guid: '8C5E7FDA-E8BF-4A96-9A85-A6E23A8C635C' })).data;
    expect(pcCalls.some((a) => a[0] === '/setactive' && a[1] === '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c')).toBe(true);
    expect(r.find((p: any) => p.active).name).toBe('Performances élevées');
    const n = pcCalls.length;
    for (const guid of ['pas-un-guid', '00000000-0000-0000-0000-000000000000', '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c; calc']) expect((await call('win:power:set', { guid })).ok).toBe(false);
    expect(pcCalls.slice(n).some((a) => a[0] === '/setactive')).toBe(false);
  });
  it('périphériques présents', async () => {
    expect((await call('win:devices')).data).toEqual([{ name: 'Logitech G Pro', class: 'Mouse', status: 'OK', manufacturer: 'Logitech' }]);
  });
  it('n’ouvre que des pages Paramètres connues', async () => {
    await call('win:openSettings', { page: 'update' });
    expect(opened).toEqual(['ms-settings:windowsupdate']);
    expect((await call('win:openSettings', { page: 'http://evil' })).ok).toBe(false);
  });
  it('les scripts ne contiennent aucune interpolation de données externes', () => {
    for (const s of [S.SERVICE_ACTION_SCRIPT]) expect(s).not.toMatch(/\$\{/);
  });
});

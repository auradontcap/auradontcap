import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutoAction, AutoLogEntry, AutoRule, AutoTrigger, MetricsSample } from '../src/shared/types';
import { Logger } from '../src/main/core/logger';
import { Registry } from '../src/main/core/registry';
import { registerAutomationModule } from '../src/main/modules/automation';
import { Engine, effectiveCooldownMs, isProtectedProcess } from '../src/main/modules/automation/engine';

const rule = (trigger: AutoTrigger, o: Partial<AutoRule> = {}, actions: AutoAction[] = [{ type: 'notify', title: 't', body: '' }]): AutoRule => ({
  id: 'r1', name: 'R', enabled: true, trigger, actions, cooldownSec: 0, createdAt: 0, lastRun: null, runs: 0, ...o,
});
const sample = (t: number, cpu: number, temp: number | null = 50): MetricsSample => ({
  t,
  cpu: { load: cpu, perCore: [], speedGHz: null, tempC: temp === null ? { ok: false, reason: 'absent' } : { ok: true, value: temp }, powerW: { ok: false, reason: 'x' } },
  mem: { totalB: 100, usedB: 50, availableB: 50 },
  gpu: { ok: false, reason: 'x' },
  disks: [],
  diskIO: { ok: false, reason: 'x' },
  net: { ok: false, reason: 'x' },
  hw: { ok: false, reason: 'x' },
});
const M: AutoTrigger = { type: 'metric', metric: 'cpu.load', threshold: 90, forSec: 10 };

describe('moteur : seuils', () => {
  it('exige un dépassement continu pendant la durée demandée', () => {
    const e = new Engine(0);
    const r = rule(M);
    expect(e.onSample([r], sample(0, 95))).toHaveLength(0);
    expect(e.onSample([r], sample(5000, 95))).toHaveLength(0);
    expect(e.onSample([r], sample(10_000, 95))).toHaveLength(1);
  });
  it('repart de zéro si la mesure redescend', () => {
    const e = new Engine(0);
    const r = rule(M);
    e.onSample([r], sample(0, 95));
    e.onSample([r], sample(6000, 40));
    expect(e.onSample([r], sample(11_000, 95))).toHaveLength(0);
    expect(e.onSample([r], sample(21_000, 95))).toHaveLength(1);
  });
  it('respecte le délai entre deux exécutions (minimum 60 s pour un seuil)', () => {
    const e = new Engine(0);
    const r = rule({ ...M, forSec: 0 });
    expect(e.onSample([r], sample(1000, 95))).toHaveLength(1);
    expect(e.onSample([r], sample(30_000, 95))).toHaveLength(0);
    expect(e.onSample([r], sample(62_000, 95))).toHaveLength(1);
  });
  it('ne déclenche jamais sur un capteur indisponible', () => {
    const e = new Engine(0);
    const r = rule({ type: 'metric', metric: 'cpu.temp', threshold: 1, forSec: 0 });
    expect(e.onSample([r], sample(1000, 10, null))).toHaveLength(0);
  });
  it('ignore les règles désactivées', () => {
    expect(new Engine(0).onSample([rule({ ...M, forSec: 0 }, { enabled: false })], sample(1000, 99))).toHaveLength(0);
  });
  it('impose 5 min minimum quand une action arrête un processus', () => {
    const r = rule({ ...M, forSec: 0 }, { cooldownSec: 0 }, [{ type: 'kill-process', name: 'chrome.exe' }]);
    expect(effectiveCooldownMs(r)).toBe(300_000);
  });
});

describe('moteur : horaires', () => {
  const at = (h: number, m: number, day = 3) => {
    const d = new Date(2026, 10, 25, h, m, 0); 
    expect(d.getDay()).toBe(day);
    return d;
  };
  const daily = rule({ type: 'daily', time: '08:30', days: [3] });
  it('s’exécute une fois par jour dans les 10 minutes suivant l’heure', () => {
    const e = new Engine(0);
    expect(e.onTick([daily], at(8, 29))).toHaveLength(0);
    expect(e.onTick([daily], at(8, 31))).toHaveLength(1);
    expect(e.onTick([daily], at(8, 35))).toHaveLength(0);
  });
  it('ne rattrape pas une heure largement dépassée (appli ouverte tard)', () => {
    expect(new Engine(0).onTick([daily], at(14, 0))).toHaveLength(0);
  });
  it('respecte les jours choisis', () => {
    expect(new Engine(0).onTick([rule({ type: 'daily', time: '08:30', days: [1, 2] })], at(8, 31))).toHaveLength(0);
  });
  it('intervalle : depuis le démarrage puis depuis la dernière exécution', () => {
    const e = new Engine(Date.now() - 20 * 60_000);
    const r = rule({ type: 'interval', everyMin: 15 });
    expect(e.onTick([r], new Date())).toHaveLength(1);
    expect(e.onTick([r], new Date())).toHaveLength(0);
  });
  it('démarrage : seulement les règles actives de ce type', () => {
    const e = new Engine(0);
    const list = [rule({ type: 'startup' }), rule({ type: 'startup' }, { enabled: false, id: 'r2' }), rule({ type: 'interval', everyMin: 5 }, { id: 'r3' })];
    expect(e.onStartup(list, 1000).map((r) => r.id)).toEqual(['r1']);
  });
});

describe('processus protégés', () => {
  it('refuse système, Defender et l’application', () => {
    for (const n of ['lsass.exe', 'MsMpEng.exe', 'AURADONTCAP.exe', 'Explorer.EXE', 'System']) expect(isProtectedProcess(n)).toBe(true);
    expect(isProtectedProcess('chrome.exe')).toBe(false);
  });
});

describe('module automatisations', () => {
  let dir: string;
  beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'aura-auto-'))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const mk = (confirmAnswer = true, procs: { pid: number; name: string }[] = []) => {
    let listener: ((s: MetricsSample) => void) | null = null;
    const deps = {
      notify: vi.fn(), addTask: vi.fn(), launchGame: vi.fn(async () => undefined),
      addSampleListener: (cb: (s: MetricsSample) => void) => { listener = cb; return () => void (listener = null); },
      subscribe: vi.fn(), unsubscribe: vi.fn(),
      findProcesses: vi.fn(async () => procs), killPid: vi.fn(),
      tickMs: 3_600_000, startupDelayMs: 3_600_000,
    };
    const confirm = vi.fn(async () => confirmAnswer);
    const reg = new Registry({ logger: new Logger(join(dir, 'logs')), paths: { data: dir }, emit: () => undefined, confirm });
    registerAutomationModule(reg, deps);
    return { reg, deps, confirm, feed: (s: MetricsSample) => listener?.(s) };
  };
  const save = (reg: Registry, o: Record<string, unknown>) =>
    reg.invoke('auto:save', { name: 'Test', enabled: true, trigger: { type: 'startup' }, actions: [{ type: 'notify', title: 'Salut', body: 'x' }], cooldownSec: 0, ...o }) as Promise<{ ok: boolean; data: AutoRule; error?: string }>;

  it('exécute notification + tâche + jeu lors d’un test et journalise', async () => {
    const { reg, deps } = mk();
    const r = await save(reg, { actions: [{ type: 'notify', title: 'A', body: '' }, { type: 'task', title: 'B', priority: 'high' }, { type: 'launch-game', gameId: 'steam:730' }] });
    const run = (await reg.invoke('auto:run', { id: r.data.id })) as { data: AutoLogEntry };
    expect(run.data.ok).toBe(true);
    expect(deps.notify).toHaveBeenCalledWith('A', '');
    expect(deps.addTask).toHaveBeenCalledWith('B', 'high');
    expect(deps.launchGame).toHaveBeenCalledWith('steam:730');
    const list = ((await reg.invoke('auto:list')) as { data: { rules: AutoRule[]; log: AutoLogEntry[] } }).data;
    expect(list.rules[0]?.runs).toBe(1);
    expect(list.log[0]?.steps).toHaveLength(3);
  });
  it('rejette une règle ciblant un processus protégé, ou aux champs invalides', async () => {
    const { reg } = mk();
    expect((await save(reg, { actions: [{ type: 'kill-process', name: 'MsMpEng.exe' }] })).ok).toBe(false);
    expect((await save(reg, { actions: [{ type: 'kill-process', name: 'a & calc' }] })).ok).toBe(false);
    expect((await save(reg, { trigger: { type: 'daily', time: '25:99', days: [1] } })).ok).toBe(false);
    expect((await save(reg, { actions: [] })).ok).toBe(false);
  });
  it('arrêt de processus : confirmation obligatoire, rien ne bouge si refus', async () => {
    const refuse = mk(false, [{ pid: 4242, name: 'chrome.exe' }]);
    const r = await save(refuse.reg, { actions: [{ type: 'kill-process', name: 'chrome.exe' }] });
    const run = (await refuse.reg.invoke('auto:run', { id: r.data.id })) as { data: AutoLogEntry };
    expect(refuse.confirm).toHaveBeenCalledTimes(1);
    expect(refuse.deps.killPid).not.toHaveBeenCalled();
    expect(run.data.steps[0]).toMatch(/refusé/);

    const accept = mk(true, [{ pid: 4242, name: 'chrome.exe' }, { pid: 4243, name: 'chrome.exe' }]);
    const r2 = await save(accept.reg, { actions: [{ type: 'kill-process', name: 'chrome.exe' }] });
    await accept.reg.invoke('auto:run', { id: r2.data.id });
    expect(accept.deps.killPid).toHaveBeenCalledTimes(2);
  });
  it('processus absent : aucune confirmation, aucun arrêt', async () => {
    const { reg, confirm, deps } = mk(true, []);
    const r = await save(reg, { actions: [{ type: 'kill-process', name: 'absent.exe' }] });
    await reg.invoke('auto:run', { id: r.data.id });
    expect(confirm).not.toHaveBeenCalled();
    expect(deps.killPid).not.toHaveBeenCalled();
  });
  it('une action qui échoue est journalisée sans bloquer les suivantes', async () => {
    const { reg, deps } = mk();
    deps.launchGame.mockRejectedValueOnce(new Error('Jeu introuvable.'));
    const r = await save(reg, { actions: [{ type: 'launch-game', gameId: 'x' }, { type: 'notify', title: 'Après', body: '' }] });
    const run = (await reg.invoke('auto:run', { id: r.data.id })) as { data: AutoLogEntry };
    expect(run.data.ok).toBe(false);
    expect(run.data.steps[0]).toMatch(/Jeu introuvable/);
    expect(deps.notify).toHaveBeenCalled();
  });
  it('échantillonne seulement si une règle à seuil est active, et se déclenche sur mesure réelle', async () => {
    const { reg, deps, feed } = mk();
    expect(deps.subscribe).not.toHaveBeenCalled();
    await save(reg, { trigger: { type: 'metric', metric: 'cpu.load', threshold: 90, forSec: 0 }, actions: [{ type: 'notify', title: 'CPU !', body: '' }] });
    expect(deps.subscribe).toHaveBeenCalledWith('automation');
    feed(sample(1000, 95));
    await new Promise((r) => setTimeout(r, 20));
    expect(deps.notify).toHaveBeenCalledWith('CPU !', '');
    const id = ((await reg.invoke('auto:list')) as { data: { rules: AutoRule[] } }).data.rules[0]!.id;
    await reg.invoke('auto:delete', { id });
    expect(deps.unsubscribe).toHaveBeenCalledWith('automation');
  });
  it('persiste les règles', async () => {
    await save(mk().reg, { name: 'Persistante' });
    const list = ((await mk().reg.invoke('auto:list')) as { data: { rules: AutoRule[] } }).data.rules;
    expect(list[0]?.name).toBe('Persistante');
  });
});

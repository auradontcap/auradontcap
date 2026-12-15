import { describe, expect, it } from 'vitest';
import { collectSample } from '../src/main/modules/monitoring/collector';
import { CpuMeter, NativeSource, PROBE_SCRIPT, aggregateGpu, avgFreqMHz, cpuLoadBetween, mainGpu, parseNvidiaLine, parseProbeLine, type NativeSnapshot } from '../src/main/modules/monitoring/native';
import { Sampler } from '../src/main/modules/monitoring/sampler';

const L = '0xaaaa_0xbbbb';
const line = (o: object) => JSON.stringify({ at: 1_700_000_000_000, ...o });

describe('charge CPU native', () => {
  it('calcule la charge par cœur et globale entre deux relevés', () => {
    const a = [{ idle: 100, total: 200 }, { idle: 50, total: 100 }];
    const b = [{ idle: 150, total: 300 }, { idle: 50, total: 200 }];
    const r = cpuLoadBetween(a, b)!;
    expect(r.perCore).toEqual([50, 100]);
    expect(r.load).toBe(75);
  });
  it('refuse sans relevé précédent ou si le nombre de cœurs change (pas de valeur inventée)', () => {
    expect(cpuLoadBetween(null, [{ idle: 1, total: 2 }])).toBeNull();
    expect(cpuLoadBetween([{ idle: 1, total: 2 }], [])).toBeNull();
    const m = new CpuMeter();
    expect(m.read(() => [{ idle: 1, total: 2 }])).toBeNull();
    expect(m.read(() => [{ idle: 2, total: 4 }])).toEqual({ load: 50, perCore: [50] });
  });
});

describe('GPU : compteurs Windows', () => {
  it('somme par type de moteur sur tous les processus puis prend le plus sollicité', () => {
    const e = [
      { n: `pid_1_luid_${L}_phys_0_eng_0_engtype_3D`, u: 30 },
      { n: `pid_2_luid_${L}_phys_0_eng_0_engtype_3D`, u: 25 },
      { n: `pid_2_luid_${L}_phys_0_eng_1_engtype_Copy`, u: 10 },
      { n: 'bruit', u: 99 },
    ];
    const g = aggregateGpu(e, [{ n: `luid_${L}_phys_0`, d: 2 * 1_048_576 * 1024 }]);
    expect(g).toEqual([{ luid: L, load: 55, vramUsedMB: 2048 }]);
  });
  it('plafonne à 100 et choisit l’adaptateur qui a le plus de VRAM utilisée', () => {
    const g = aggregateGpu(
      [{ n: 'pid_1_luid_0x1_0x2_phys_0_eng_0_engtype_3D', u: 140 }],
      [{ n: 'luid_0x1_0x2_phys_0', d: 100 * 1_048_576 }, { n: 'luid_0x3_0x4_phys_0', d: 4000 * 1_048_576 }],
    );
    expect(g.find((x) => x.luid === '0x1_0x2')!.load).toBe(100);
    expect(mainGpu(g)!.luid).toBe('0x3_0x4');
    expect(mainGpu([])).toBeNull();
  });
});

describe('sonde : lecture d’une ligne', () => {
  it('fréquence réelle = nominal × performance, thermique en °C, réseau le plus actif', () => {
    const s = parseProbeLine(
      line({
        cpu: [{ n: '0,0', p: 50, f: 3000 }, { n: '0,1', p: 150, f: 3000 }, { n: '0,_Total', p: 100, f: 3000 }, { n: '_Total', p: 100, f: 3000 }],
        therm: [{ n: 'TZ00', k: 3000, h: 3231 }, { n: 'TZ01', k: 0, h: 0 }, { n: 'TZ02', k: 1, h: 1 }],
        disk: [{ n: '0 C:', r: 1, w: 1 }, { n: '_Total', r: 1000, w: 2000 }],
        net: [{ n: 'Loopback Pseudo-Interface 1', rx: 9e9, tx: 0 }, { n: 'Ethernet', rx: 500, tx: 100 }, { n: 'Wi-Fi', rx: 5, tx: 5 }],
        dtemps: [{ n: 'NVMe', t: 41 }, { n: 'HDD', t: null }],
      }),
    )!;
    expect(s.freqMHz).toBe(3000);
    expect(s.thermal).toEqual([{ name: 'TZ00', tempC: 50 }]); // 323.1 K ; valeurs absurdes écartées
    expect(s.diskIO).toEqual({ readBps: 1000, writeBps: 2000 });
    expect(s.net).toEqual({ iface: 'Ethernet', rxBps: 500, txBps: 100 });
    expect(s.diskTemps).toEqual([{ name: 'NVMe', tempC: 41 }]);
  });
  it('un seul élément (PowerShell n’emballe pas) et lignes invalides', () => {
    const s = parseProbeLine(line({ cpu: { n: '0,0', p: 100, f: 2400 }, gpu: [], therm: [] }))!;
    expect(s.freqMHz).toBe(2400);
    expect(s.diskTemps).toBeNull();
    expect(s.diskIO).toBeNull();
    expect(parseProbeLine('pas du json')).toBeNull();
    expect(parseProbeLine('{"x":1}')).toBeNull();
    expect(avgFreqMHz([])).toBeNull();
  });
  it('le script de sonde est une constante sans interpolation et ne modifie rien', () => {
    expect(PROBE_SCRIPT).not.toMatch(/\$\{|Set-|Remove-|Stop-|Disable-|Invoke-Expression|iex /i);
  });
});

describe('nvidia-smi', () => {
  it('lit une ligne et traite [N/A] comme absent', () => {
    expect(parseNvidiaLine('NVIDIA GeForce RTX 4070, 61, 37, 2210, 12282, 98.5, 45, 2535')).toEqual({
      name: 'NVIDIA GeForce RTX 4070', tempC: 61, load: 37, vramUsedMB: 2210, vramTotalMB: 12282, powerW: 98.5, fanPct: 45, coreMHz: 2535,
    });
    expect(parseNvidiaLine('NVIDIA GeForce MX150, 50, 3, 100, 2048, [N/A], [Not Supported], 1500')).toMatchObject({ powerW: null, fanPct: null });
    expect(parseNvidiaLine('')).toBeNull();
    expect(parseNvidiaLine('a,b')).toBeNull();
  });
});

describe('échantillon natif', () => {
  const snap: NativeSnapshot = {
    at: Date.now(), freqMHz: 4200, gpus: [{ luid: 'x', load: 12, vramUsedMB: 800 }], thermal: [{ name: 'TZ00', tempC: 47 }],
    diskIO: { readBps: 10, writeBps: 20 }, net: { iface: 'Ethernet', rxBps: 1, txBps: 2 }, diskTemps: [{ name: 'NVMe', tempC: 39 }],
  };
  const fake = (nvidia: object | null) =>
    ({ latest: () => ({ snap, nvidia }), status: () => ({ platform: true, probe: true, nvidia: !!nvidia, notes: [] }), running: true, isLaptop: false, setThermalSuppressed: () => undefined }) as unknown as NativeSource;

  it('assemble des mesures réelles et dit d’où vient la température', async () => {
    const s = await collectSample(undefined, fake({ name: 'RTX', load: 20, tempC: 60, vramUsedMB: 1000, vramTotalMB: 8000, powerW: 90, fanPct: 40, coreMHz: 2000 }));
    expect(s.source?.native).toBe(true);
    expect(s.cpu.speedGHz).toBe(4.2);
    expect(s.cpu.tempC).toEqual({ ok: true, value: 47 });
    expect(s.cpu.tempSource).toMatch(/ACPI.*approximation/);
    expect(s.cpu.powerW.ok).toBe(false);
    expect(s.gpu).toMatchObject({ ok: true, value: { name: 'RTX', tempC: 60, load: 20, powerW: 90 } });
    expect(s.diskIO).toEqual({ ok: true, value: { readBps: 10, writeBps: 20 } });
    expect(s.hw).toEqual({ ok: true, value: { storage: [{ name: 'NVMe', tempC: 39 }], fans: [], board: [] } });
  });
  it('sans zone thermique : indisponible avec la raison, jamais une valeur par défaut', async () => {
    const n = { ...snap, thermal: [], diskTemps: null };
    const s = await collectSample(undefined, { latest: () => ({ snap: n, nvidia: null }), status: () => ({ platform: true, probe: true, nvidia: false, notes: [] }), running: true, isLaptop: false, setThermalSuppressed: () => undefined } as unknown as NativeSource);
    expect(s.cpu.tempC.ok).toBe(false);
    expect(s.hw.ok).toBe(false);
  });
});

describe('cycle de vie de la sonde', () => {
  it('ne démarre rien hors Windows', () => {
    const n = new NativeSource({ isWindows: false });
    n.start();
    expect(n.running).toBe(false);
    expect(n.latest()).toBeNull();
  });
  it('ne relance PowerShell qu’une fois : pause = sonde endormie, reprise = simple réveil (pas de pic de CPU au retour)', async () => {
    const { EventEmitter } = await import('node:events');
    const spawned: string[] = [];
    const writes: string[] = [];
    const killed: string[] = [];
    const fake = (cmd: string) => {
      spawned.push(cmd);
      const c = new EventEmitter() as unknown as { stdout: EventEmitter & { setEncoding: () => void }; stderr: EventEmitter; stdin: { write: (x: string) => void; end: () => void; on: () => void }; kill: () => void; on: EventEmitter['on'] };
      c.stdout = Object.assign(new EventEmitter(), { setEncoding: () => undefined });
      c.stderr = new EventEmitter();
      c.stdin = { write: (x: string) => void writes.push(x), end: () => undefined, on: () => undefined };
      c.kill = () => void killed.push(cmd);
      return c;
    };
    const n = new NativeSource({ isWindows: true, spawn: fake as never, nvidiaPaths: ['smi'] });
    n.setThermalSuppressed(false);
    n.start();
    expect(spawned.filter((x) => x === 'powershell.exe')).toHaveLength(1);
    expect(writes).toHaveLength(1); // une mesure demandée (JSON des groupes à lire), aucune boucle active côté PowerShell
    expect(JSON.parse(writes[0]!)).toMatchObject({ c: 1, g: 0, t: 1 });
    n.stop(); // fenêtre réduite : plus de mesure, nvidia-smi coupé, sonde conservée
    expect(killed).toEqual(['smi']);
    n.start(); // retour de la fenêtre
    expect(spawned.filter((x) => x === 'powershell.exe')).toHaveLength(1);
    expect(writes.length).toBe(2);
    n.dispose();
    expect(killed).toContain('powershell.exe');
  });
  it('l’échantillonneur démarre la sonde à l’abonnement et l’arrête au dernier désabonnement', () => {
    const ev: boolean[] = [];
    const s = new Sampler(async () => ({}) as never, () => undefined, 1000, 10, (a) => ev.push(a));
    s.subscribe('a');
    s.subscribe('b');
    s.setPace(500); // changement de rythme : pas de redémarrage
    s.unsubscribe('a');
    s.unsubscribe('b');
    expect(ev).toEqual([true, false]);
    s.subscribe('c');
    s.setPace(0); // jeu en cours : arrêt
    expect(ev).toEqual([true, false, true, false]);
    s.stop();
  });
});

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Logger } from '../src/main/core/logger';
import { Registry } from '../src/main/core/registry';
import { registerMonitoringModule } from '../src/main/modules/monitoring';
import { PNP_ID, normalizeInventory } from '../src/main/modules/monitoring/inventory';

describe('inventaire matériel', () => {
  it('normalise (éléments uniques, valeurs absentes, bruit écarté) et marque les classes modifiables', () => {
    const inv = normalizeInventory({
      cpu: { name: ' Ryzen 7 ', cores: 8, threads: '16', maxMHz: 4500 },
      ram: [{ slot: 'DIMM A', bytes: 8589934592, mhz: 3200, vendor: 'X', part: 'P ' }],
      devices: [
        { id: 'USB\\VID_1', name: 'Webcam', cls: 'Camera', status: 'OK' },
        { id: 'ROOT\\X', name: 'Pilote logiciel', cls: 'SoftwareDevice', status: 'OK' },
        { id: 'ACPI\\CPU', name: 'Processeur', cls: 'Processor', status: 'OK' },
      ],
    });
    expect(inv.cpu[0]).toMatchObject({ name: 'Ryzen 7', threads: 16 });
    expect(inv.gpu).toEqual([]);
    expect(inv.devices.map((d) => [d.name, d.canToggle])).toEqual([['Webcam', true], ['Processeur', false]]);
    expect(normalizeInventory(null).cpu).toEqual([]);
  });
  it('refuse les identifiants de périphérique douteux', () => {
    expect(PNP_ID.test('USB\\VID_046D&PID_0825\\1234')).toBe(true);
    for (const bad of ['a; Remove-Item *', 'x$(calc)', '"quoted"', '']) expect(PNP_ID.test(bad)).toBe(false);
  });
});

describe('hw:device:set', () => {
  const mk = (cls: string, ok = true) => {
    const dir = mkdtempSync(join(tmpdir(), 'aura-hw-'));
    const calls: { script: string; env?: Record<string, string> }[] = [];
    const run = async (script: string, env?: Record<string, string>) => {
      calls.push({ script, env });
      return script.includes('Get-PnpDevice') ? JSON.stringify({ id: 'USB\\A', name: 'Webcam', cls, status: 'OK' }) : '';
    };
    const reg = new Registry({ logger: new Logger(join(dir, 'l')), paths: { data: dir }, emit: () => undefined, confirm: async () => ok });
    const mon = registerMonitoringModule(reg, { run });
    return { reg, calls, done: () => (mon.subscribe, rmSync(dir, { recursive: true, force: true })) };
  };
  it('désactive un périphérique autorisé après confirmation, identifiant passé par l’environnement', async () => {
    const { reg, calls, done } = mk('Camera');
    const r = (await reg.invoke('hw:device:set', { id: 'USB\\A', enable: false })) as { ok: boolean; data: boolean };
    expect(r.data).toBe(true);
    const t = calls.find((c) => c.script.includes('Disable-PnpDevice'))!;
    expect(t.env).toEqual({ AURA_DEV: 'USB\\A', AURA_ENABLE: '0' });
    expect(t.script).not.toContain('USB');
    done();
  });
  it('ne touche jamais au cœur du PC, ni sans confirmation', async () => {
    const a = mk('Display');
    expect(((await a.reg.invoke('hw:device:set', { id: 'USB\\A', enable: false })) as { ok: boolean }).ok).toBe(false);
    expect(a.calls.some((c) => c.script.includes('Disable-PnpDevice'))).toBe(false);
    const b = mk('Camera', false);
    await b.reg.invoke('hw:device:set', { id: 'USB\\A', enable: false });
    expect(b.calls.some((c) => c.script.includes('Disable-PnpDevice'))).toBe(false);
    a.done();
    b.done();
  });
});

import { EventEmitter } from 'node:events';
import { totalmem } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { collectSample, readMem, ttl } from '../src/main/modules/monitoring/collector';
import { NativeSource, PROBE_SCRIPT, THERMAL_MIN_MS, parseProbePartial } from '../src/main/modules/monitoring/native';
import { ALL_NEEDS, NO_NEEDS, alertNeeds, needsFor } from '../src/main/modules/monitoring/needs';
import { DEFAULT_RULES } from '../src/main/modules/monitoring/alerts';
import { readFileSync } from 'node:fs';

describe('RAM native (aucun processus externe)', () => {
  it('lit totalmem/freemem en octets, cohérent et sans systeminformation.mem()', () => {
    const m = readMem();
    expect(m.totalB).toBe(totalmem());
    expect(m.usedB + m.availableB).toBe(m.totalB);
    expect(m.totalB).toBeGreaterThan(1e8); // des octets, pas des Mo
    const src = readFileSync('src/main/modules/monitoring/collector.ts', 'utf8');
    expect(src).not.toMatch(/si\.mem\(/);
    expect(src).toMatch(/gfxStatic: ttl\(\(\) => si\.graphics\(\), 600_000\)/);
  });
});

describe('cache ttl', () => {
  it('fusionne les appels simultanés et respecte la durée de vie (10 min pour le GPU statique)', async () => {
    let t = 0;
    const fn = vi.fn(async () => 'x');
    const c = ttl(fn, 600_000, () => t);
    await Promise.all([c(), c(), c(), c()]);
    t = 599_000;
    await c();
    expect(fn).toHaveBeenCalledTimes(1);
    t = 600_001;
    await c();
    expect(fn).toHaveBeenCalledTimes(2);
  });
});

describe('sondes selon les pages ouvertes', () => {
  it('aucune page = aucune sonde ; chaque page ne demande que ce qu’elle affiche', () => {
    expect(needsFor([], DEFAULT_RULES)).toEqual(NO_NEEDS);
    const net = needsFor(['network'], []);
    expect(net).toMatchObject({ net: true, gpu: false, thermal: 'none', smart: false, diskIO: false, fs: false });
    const storage = needsFor(['storage'], []);
    expect(storage).toMatchObject({ fs: true, net: false, gpu: false, thermal: 'none' });
    const home = needsFor(['home'], []);
    expect(home).toMatchObject({ gpu: true, thermal: 'laptop', net: false, diskIO: false, freq: false });
    expect(needsFor(['hardware'], []).thermal).toBe('always');
    expect(needsFor(['automation'], [])).toEqual(ALL_NEEDS); // inconnu = tout (sûr)
  });
  it('les alertes par défaut n’imposent jamais la zone thermique sur un PC fixe ni les compteurs GPU Windows', () => {
    const a = alertNeeds(DEFAULT_RULES);
    expect(a.thermal).toBe('laptop');
    expect(a.gpuTemp).toBe(true);
    const n = needsFor(['network'], DEFAULT_RULES);
    expect(n.gpu).toBe(false); // gpuTemp = nvidia-smi seul
    expect(n.thermal).toBe('laptop');
  });
});

function fakeSource() {
  const writes: string[] = [];
  const spawned: string[] = [];
  const killed: string[] = [];
  let probeOut!: EventEmitter & { setEncoding: () => void };
  const fake = (cmd: string) => {
    spawned.push(cmd);
    const out = Object.assign(new EventEmitter(), { setEncoding: () => undefined });
    if (cmd === 'powershell.exe') probeOut = out;
    const c = new EventEmitter() as unknown as Record<string, unknown>;
    c['stdout'] = out;
    c['stderr'] = new EventEmitter();
    c['stdin'] = { write: (x: string) => void writes.push(x), end: () => undefined, on: () => undefined };
    c['kill'] = () => void killed.push(cmd);
    return c;
  };
  const n = new NativeSource({ isWindows: true, spawn: fake as never, nvidiaPaths: ['smi'] });
  const reply = (o: Record<string, unknown>) => probeOut.emit('data', JSON.stringify({ at: Date.now(), ...o }) + '\n');
  return { n, writes, spawned, killed, reply };
}
const lastFlags = (w: string[]) => JSON.parse(w[w.length - 1]!) as Record<string, number>;

describe('sonde native : demandes ciblées', () => {
  it('le script PowerShell ne lit un groupe que s’il est demandé, et un seul processus tourne', () => {
    for (const k of ['F \'t\'', 'F \'g\'', 'F \'d\'', 'F \'n\'', 'F \'s\'', 'F \'c\'']) expect(PROBE_SCRIPT).toContain(`if(${k})`);
    expect(PROBE_SCRIPT).toContain('ThermalZoneInformation');
    expect(PROBE_SCRIPT).not.toMatch(/while\(\$true\)|Start-Sleep/); // aucune boucle active
  });
  it('page réseau seule : seulement « net » est lu — ni thermique, ni GPU, ni SMART, et nvidia-smi n’est pas lancé', () => {
    const s = fakeSource();
    s.n.setNeeds(needsFor(['network'], []));
    s.n.start();
    expect(lastFlags(s.writes)).toEqual({ c: 0, g: 0, t: 0, d: 0, n: 1, s: 0, v: 0 });
    expect(s.spawned).toEqual(['powershell.exe']);
  });
  it('le thermique est espacé d’au moins 5 s et seulement sur portable (vue Accueil)', () => {
    const s = fakeSource();
    s.n.setNeeds(needsFor(['home'], []));
    s.n.start();
    s.reply({ lap: false });
    expect(s.n.isLaptop).toBe(false);
    expect(s.n.flags().t).toBe(0); // PC fixe : jamais depuis l'Accueil
    const l = fakeSource();
    l.n.setNeeds(needsFor(['home'], []));
    l.n.start();
    l.reply({ lap: true });
    l.n.setThermalSuppressed(false);
    const t0 = Date.now();
    expect(l.n.flags(t0).t).toBe(1);
    (l.n as unknown as { lastT: number }).lastT = t0;
    expect(l.n.flags(t0 + 1000).t).toBe(0);
    expect(l.n.flags(t0 + THERMAL_MIN_MS).t).toBe(1);
  });
  it('vue Matériel : thermique aussi sur PC fixe ; LibreHardwareMonitor exploitable = thermique ignoré', () => {
    const s = fakeSource();
    s.n.setNeeds(needsFor(['hardware'], []));
    s.n.start();
    expect(s.n.flags().t).toBe(0);
    s.reply({ lap: false });
    s.n.setThermalSuppressed(false);
    const later = Date.now() + THERMAL_MIN_MS + 1;
    expect(s.n.flags(later).t).toBe(1);
    s.n.setThermalSuppressed(true);
    expect(s.n.flags(later).t).toBe(0);
    s.n.setThermalSuppressed(false);
    expect(s.n.flags(later).t).toBe(1);
  });
  it('NVIDIA : nvidia-smi fournit le GPU, les compteurs GPU Windows (lourds) ne sont pas lus', () => {
    const s = fakeSource();
    s.n.setNeeds(needsFor(['home'], []));
    s.n.start();
    expect(s.spawned).toContain('smi');
    expect(s.n.flags().g).toBe(0); // nvidia-smi lancé ou en cours d'essai
  });
  it('sans nvidia-smi (AMD/Intel) : repli sur les compteurs GPU Windows', () => {
    const w: string[] = [];
    const mk = (cmd: string) => {
      const out = Object.assign(new EventEmitter(), { setEncoding: () => undefined });
      const c = new EventEmitter() as unknown as Record<string, unknown>;
      c['stdout'] = out; c['stderr'] = new EventEmitter(); c['kill'] = () => undefined;
      c['stdin'] = { write: (x: string) => void w.push(x), end: () => undefined, on: () => undefined };
      if (cmd === 'smi') setImmediate(() => (c as unknown as EventEmitter).emit('error', new Error('ENOENT')));
      return c;
    };
    const n = new NativeSource({ isWindows: true, spawn: mk as never, nvidiaPaths: ['smi'] });
    n.setNeeds(needsFor(['hardware'], []));
    n.start();
    return new Promise<void>((resolve, reject) => setImmediate(() => { try { expect(n.flags().g).toBe(1); resolve(); } catch (e) { reject(e); } }));
  });
  it('un groupe non demandé n’est jamais servi avec une vieille valeur', () => {
    const s = fakeSource();
    s.n.setNeeds(needsFor(['network'], []));
    s.n.start();
    s.reply({ net: [{ n: 'Ethernet', rx: 10, tx: 20 }] });
    const a = s.n.latest()!;
    expect(a.snap.net).toMatchObject({ iface: 'Ethernet', rxBps: 10 });
    expect(a.snap.thermal).toEqual([]);
    const later = s.n.latest(Date.now() + 60_000)!;
    expect(later.snap.net).toBeNull();
  });
  it('lit une ligne partielle : seules les clés présentes comptent', () => {
    const p = parseProbePartial(JSON.stringify({ at: 1, therm: [{ n: 'TZ', k: 3000 }], lap: true }))!;
    expect(p.present).toEqual({ freq: false, gpu: false, thermal: true, disk: false, net: false, smart: false, vols: false });
    expect(p.laptop).toBe(true);
  });
});

describe('collecte : seul ce qui est demandé est mesuré', () => {
  it('page réseau : pas de GPU statique, pas de volumes, pas de LibreHardwareMonitor, RAM native', async () => {
    const lhm = vi.fn();
    const n = new NativeSource({ isWindows: true, spawn: fakeSource().n as never });
    const fake = {
      latest: () => ({ snap: { at: Date.now(), freqMHz: null, gpus: [], thermal: [], diskIO: null, net: { iface: 'Eth', rxBps: 1, txBps: 2 }, diskTemps: null }, nvidia: null }),
      status: () => ({ platform: true, probe: true, nvidia: false, notes: [] }),
      running: true, isLaptop: false, setThermalSuppressed: vi.fn(),
    } as unknown as NativeSource;
    void n;
    const s = await collectSample(lhm as never, fake, () => needsFor(['network'], []));
    expect(lhm).not.toHaveBeenCalled();
    expect(s.disks).toEqual([]);
    expect(s.gpu.ok).toBe(false);
    expect(s.net).toEqual({ ok: true, value: { iface: 'Eth', rxBps: 1, txBps: 2 } });
    expect(s.mem.totalB).toBe(totalmem());
    expect(s.cpu.tempC.ok).toBe(false);
  });
  it('LibreHardwareMonitor exploitable : la zone thermique est coupée ; sinon sur PC fixe l’Accueil l’explique', async () => {
    const suppress = vi.fn();
    const mk = (laptop: boolean) => ({
      latest: () => ({ snap: { at: Date.now(), freqMHz: null, gpus: [], thermal: [], diskIO: null, net: null, diskTemps: null }, nvidia: { name: 'GPU', load: null, tempC: null, vramUsedMB: null, vramTotalMB: null, powerW: null, fanPct: null, coreMHz: null } }),
      status: () => ({ platform: true, probe: true, nvidia: false, notes: [] }),
      running: true, isLaptop: laptop, setThermalSuppressed: suppress,
    }) as unknown as NativeSource;
    const lhm = async () => ({ ok: true as const, value: { cpuTempC: 61, cpuPowerW: null, gpuName: null, gpuTempC: null, gpuPowerW: null, hw: { storage: [], fans: [], board: [] } } });
    const a = await collectSample(lhm, mk(false), () => needsFor(['home'], []));
    expect(suppress).toHaveBeenLastCalledWith(true);
    expect(a.cpu.tempC).toEqual({ ok: true, value: 61 });
    const none = async () => ({ ok: false as const, reason: 'absent' });
    const b = await collectSample(none, mk(false), () => needsFor(['home'], []));
    expect(suppress).toHaveBeenLastCalledWith(false);
    expect(b.cpu.tempC.ok).toBe(false);
    expect(JSON.stringify(b.cpu.tempC)).toContain('PC fixe');
  });
});

describe('temps de jeu : plus de processus complet toutes les minutes', () => {
  it('lit les chemins par la sonde déjà chargée (une seule instance PowerShell)', async () => {
    const s = fakeSource();
    const p1 = s.n.processPaths();
    expect(lastFlags(s.writes)).toEqual({ c: 0, g: 0, t: 0, d: 0, n: 0, s: 0, v: 0, p: 1 });
    s.reply({ procs: ['C:\\Games\\a.exe', 'C:\\b.exe'] });
    expect(await p1).toEqual(['C:\\Games\\a.exe', 'C:\\b.exe']);
    const p2 = s.n.processPaths();
    s.reply({ procs: [] });
    expect(await p2).toEqual([]);
    expect(s.spawned.filter((x) => x === 'powershell.exe')).toHaveLength(1);
    expect(s.spawned).not.toContain('smi'); // aucune mesure périodique : pas de nvidia-smi
    s.n.dispose();
  });
  it('hors Windows : refusé proprement (l’appelant a son repli)', async () => {
    await expect(new NativeSource({ isWindows: false }).processPaths()).rejects.toThrow();
  });
});

describe('sonde native : volumes', () => {
  it('lit les volumes logiques envoyés par la sonde et calcule l’occupation', () => {
    const p = parseProbePartial(JSON.stringify({ at: 1, vols: [{ d: 'C:', f: 'NTFS', s: 1000, u: 250 }, { d: 'X:', f: '', s: 0, u: 0 }] }))!;
    expect(p.present.vols).toBe(true);
    expect(p.snap.vols).toEqual([{ mount: 'C:', fs: 'NTFS', sizeB: 1000, usedB: 750, usePct: 75 }]);
  });
});

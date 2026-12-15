import { spawn, type ChildProcess } from 'node:child_process';
import { cpus } from 'node:os';
import { ALL_NEEDS, type Needs } from './needs';

/**
 * Collecte matérielle NATIVE (sans LibreHardwareMonitor ni pilote tiers).
 *  - Charge CPU : temps CPU du système (os.cpus), mesuré à l'instant de chaque échantillon.
 *  - Fréquence, GPU (charge, mémoire), zones thermiques ACPI, débits disque/réseau, températures SMART :
 *    classes de compteurs Windows (WMI « PerfFormattedData », indépendantes de la langue), lues une fois par seconde
 *    par un seul PowerShell persistant qui n'existe que tant qu'une page demande les mesures.
 *  - NVIDIA : nvidia-smi en boucle (livré avec le pilote) pour température, puissance, ventilateur, horloges.
 * Un capteur que Windows n'expose pas reste absent (null) : jamais de valeur inventée.
 */


export type CpuTimes = { idle: number; total: number }[];

export function readCpuTimes(): CpuTimes {
  return cpus().map((c) => {
    const t = c.times;
    return { idle: t.idle, total: t.user + t.nice + t.sys + t.idle + t.irq };
  });
}

/** Charge (0–100) par cœur logique entre deux relevés ; null tant qu'il n'y a pas de relevé précédent. */
export function cpuLoadBetween(prev: CpuTimes | null, cur: CpuTimes): { load: number; perCore: number[] } | null {
  if (!prev || prev.length !== cur.length || cur.length === 0) return null;
  const perCore = cur.map((c, i) => {
    const dt = c.total - prev[i]!.total;
    const di = c.idle - prev[i]!.idle;
    return dt > 0 ? Math.min(100, Math.max(0, (1 - di / dt) * 100)) : 0;
  });
  const dt = cur.reduce((a, c, i) => a + (c.total - prev[i]!.total), 0);
  const di = cur.reduce((a, c, i) => a + (c.idle - prev[i]!.idle), 0);
  const load = dt > 0 ? Math.min(100, Math.max(0, (1 - di / dt) * 100)) : 0;
  const r1 = (x: number) => Math.round(x * 10) / 10;
  return { load: r1(load), perCore: perCore.map(r1) };
}

export class CpuMeter {
  private prev: CpuTimes | null = null;
  read(read: () => CpuTimes = readCpuTimes): { load: number; perCore: number[] } | null {
    const cur = read();
    const r = cpuLoadBetween(this.prev, cur);
    this.prev = cur;
    return r;
  }
  reset(): void {
    this.prev = null;
  }
}


export interface ProbeGpu {
  luid: string;
  /** Charge du moteur le plus sollicité (comme le Gestionnaire des tâches), 0–100. */
  load: number;
  /** Mémoire dédiée utilisée, en Mo. */
  vramUsedMB: number | null;
}

export interface NativeSnapshot {
  at: number;
  freqMHz: number | null;
  gpus: ProbeGpu[];
  thermal: { name: string; tempC: number }[];
  diskIO: { readBps: number; writeBps: number } | null;
  net: { iface: string; rxBps: number; txBps: number } | null;
  /** Températures SMART des disques (rafraîchies toutes les ~15 s). */
  diskTemps: { name: string; tempC: number }[] | null;
  /** Occupation des volumes locaux (lue par la sonde : aucun processus supplémentaire). */
  vols?: { mount: string; fs: string; sizeB: number; usedB: number; usePct: number }[] | null;
}

const arr = <T>(v: T | T[] | null | undefined): T[] => (v === null || v === undefined ? [] : Array.isArray(v) ? v : [v]);
const n = (v: unknown): number | null => {
  const x = typeof v === 'string' ? Number(v) : v;
  return typeof x === 'number' && Number.isFinite(x) ? x : null;
};

const ENG = /luid_(0x[0-9a-f]+_0x[0-9a-f]+)_phys_\d+_eng_\d+_engtype_(.+)$/i;
const MEM = /luid_(0x[0-9a-f]+_0x[0-9a-f]+)_phys_\d+/i;

/** Agrège les moteurs GPU : somme par (adaptateur, type de moteur) sur tous les processus, puis max sur les types. */
export function aggregateGpu(engines: { n: string; u: number }[], memory: { n: string; d: number }[]): ProbeGpu[] {
  const sums = new Map<string, Map<string, number>>();
  for (const e of engines) {
    const m = ENG.exec(e.n ?? '');
    if (!m || !Number.isFinite(e.u)) continue;
    const byType = sums.get(m[1]!.toLowerCase()) ?? new Map<string, number>();
    byType.set(m[2]!.toLowerCase(), (byType.get(m[2]!.toLowerCase()) ?? 0) + e.u);
    sums.set(m[1]!.toLowerCase(), byType);
  }
  const mem = new Map<string, number>();
  for (const x of memory) {
    const m = MEM.exec(x.n ?? '');
    if (m && Number.isFinite(x.d)) mem.set(m[1]!.toLowerCase(), x.d);
  }
  const luids = new Set([...sums.keys(), ...mem.keys()]);
  return [...luids].map((luid) => {
    const t = sums.get(luid);
    const load = t ? Math.min(100, Math.max(0, Math.max(0, ...t.values()))) : 0;
    const d = mem.get(luid);
    return { luid, load: Math.round(load * 10) / 10, vramUsedMB: d === undefined ? null : Math.round(d / 1_048_576) };
  });
}

/** Adaptateur principal : celui qui utilise le plus de mémoire dédiée (le GPU discret en jeu), puis le plus chargé. */
export function mainGpu(gpus: ProbeGpu[]): ProbeGpu | null {
  return [...gpus].sort((a, b) => (b.vramUsedMB ?? 0) - (a.vramUsedMB ?? 0) || b.load - a.load)[0] ?? null;
}

/** Fréquence moyenne réelle : fréquence nominale × % de performance, moyennée sur les cœurs logiques. */
export function avgFreqMHz(rows: { n: string; p: number | null; f: number | null }[]): number | null {
  const v = rows
    .filter((r) => /^\d+,\d+$/.test(r.n ?? '') && r.p !== null && r.f !== null && r.f > 0)
    .map((r) => (r.f! * r.p!) / 100);
  return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null;
}

/** Interprète une ligne JSON de la sonde ; null si la ligne n'est pas exploitable. */
export function parseProbeLine(line: string): NativeSnapshot | null {
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!o || typeof o !== 'object' || n(o['at']) === null) return null;
  const cpu = arr(o['cpu'] as Record<string, unknown>[]).map((r) => ({ n: String(r['n'] ?? ''), p: n(r['p']), f: n(r['f']) }));
  const engines = arr(o['gpu'] as Record<string, unknown>[]).map((r) => ({ n: String(r['n'] ?? ''), u: n(r['u']) ?? NaN }));
  const gmem = arr(o['gmem'] as Record<string, unknown>[]).map((r) => ({ n: String(r['n'] ?? ''), d: n(r['d']) ?? NaN }));
  const thermal = arr(o['therm'] as Record<string, unknown>[])
    .map((r) => {
      const hp = n(r['h']);
      const k = hp !== null && hp > 0 ? hp / 10 : n(r['k']);
      return { name: String(r['n'] ?? ''), tempC: k !== null ? Math.round((k - 273.15) * 10) / 10 : NaN };
    })
    .filter((t) => Number.isFinite(t.tempC) && t.tempC > 0 && t.tempC < 150); // hors plage = capteur non fiable
  const disk = arr(o['disk'] as Record<string, unknown>[]).find((r) => r['n'] === '_Total');
  const nets = arr(o['net'] as Record<string, unknown>[])
    .filter((r) => !/loopback|isatap|teredo|pseudo/i.test(String(r['n'] ?? '')))
    .map((r) => ({ iface: String(r['n']), rxBps: n(r['rx']) ?? 0, txBps: n(r['tx']) ?? 0 }))
    .sort((a, b) => b.rxBps + b.txBps - (a.rxBps + a.txBps));
  const dt = o['dtemps'];
  const vols = 'vols' in o
    ? arr(o['vols'] as Record<string, unknown>[])
        .map((r) => ({ mount: String(r['d'] ?? ''), fs: String(r['f'] ?? ''), sizeB: n(r['s']) ?? 0, free: n(r['u']) ?? 0 }))
        .filter((v) => v.mount && v.sizeB > 0)
        .map((v) => ({ mount: v.mount, fs: v.fs, sizeB: v.sizeB, usedB: Math.max(0, v.sizeB - v.free), usePct: Math.round(((v.sizeB - v.free) / v.sizeB) * 1000) / 10 }))
    : null;
  return {
    at: n(o['at'])!,
    vols,
    freqMHz: avgFreqMHz(cpu),
    gpus: aggregateGpu(engines, gmem),
    thermal,
    diskIO: disk ? { readBps: n(disk['r']) ?? 0, writeBps: n(disk['w']) ?? 0 } : null,
    net: nets[0] ?? null,
    diskTemps:
      dt === undefined || dt === null
        ? null
        : arr(dt as Record<string, unknown>[])
            .map((r) => ({ name: String(r['n'] ?? 'Disque'), tempC: n(r['t']) }))
            .filter((d): d is { name: string; tempC: number } => d.tempC !== null && d.tempC > 0 && d.tempC < 150),
  };
}

/** Une mesure partielle : seuls les groupes demandés sont lus (les autres clés sont absentes de la ligne). */
export type ProbeGroup = 'freq' | 'gpu' | 'thermal' | 'disk' | 'net' | 'smart' | 'vols';
export interface ProbeLine {
  snap: NativeSnapshot;
  present: Record<ProbeGroup, boolean>;
  /** Châssis portable détecté (batterie ou type de châssis) ; null si la ligne ne le dit pas. */
  laptop: boolean | null;
  /** Chemins des exécutables en cours (réponse à une demande « p ») ; absent pour une mesure normale. */
  procs?: string[];
}
export function parseProbePartial(line: string): ProbeLine | null {
  const snap = parseProbeLine(line);
  if (!snap) return null;
  const o = JSON.parse(line) as Record<string, unknown>;
  return {
    snap,
    present: { freq: 'cpu' in o, gpu: 'gpu' in o || 'gmem' in o, thermal: 'therm' in o, disk: 'disk' in o, net: 'net' in o, smart: 'dtemps' in o, vols: 'vols' in o },
    laptop: typeof o['lap'] === 'boolean' ? (o['lap'] as boolean) : null,
    ...('procs' in o ? { procs: arr(o['procs'] as string[]).filter((x) => typeof x === 'string') } : {}),
  };
}

/**
 * Script de la sonde : constante du dépôt, aucune donnée externe n'y est insérée.
 * Une mesure par ligne reçue ; la ligne reçue est un JSON {c,g,t,d,n,s} qui dit QUELS groupes lire (0/1).
 * Rien n'est lu qui ne soit demandé ; fin de l'entrée (AURADONTCAP fermé) = arrêt. Aucune boucle d'attente active.
 */
export const PROBE_SCRIPT = `
$ErrorActionPreference='SilentlyContinue'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
try{ [Diagnostics.Process]::GetCurrentProcess().PriorityClass='BelowNormal' }catch{}
function Q($c,[string[]]$p,$f){ if($f){ Get-CimInstance -ClassName $c -Property $p -Filter $f } else { Get-CimInstance -ClassName $c -Property $p } }
$i=0
while($null -ne ($line=[Console]::In.ReadLine())){
  $w=$null; try{ $w=$line | ConvertFrom-Json }catch{}
  function F($k){ if($null -eq $w){ return $true }; return [bool]$w.$k }
  $o=[ordered]@{ at=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }
  if($i -eq 0){
    $lap=[bool](Q Win32_Battery @('Name'))
    if(-not $lap){ $ct=@((Q Win32_SystemEnclosure @('ChassisTypes')).ChassisTypes); $lap=[bool]($ct | Where-Object { @(8,9,10,11,12,14,18,21,30,31,32) -contains $_ }) }
    $o.lap=$lap
  }
  if(F 'c'){ $o.cpu=@(Q Win32_PerfFormattedData_Counters_ProcessorInformation @('Name','PercentProcessorPerformance','ProcessorFrequency') | ForEach-Object { @{ n=$_.Name; p=$_.PercentProcessorPerformance; f=$_.ProcessorFrequency } }) }
  if(F 'g'){
    $o.gpu=@(Q Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine @('Name','UtilizationPercentage') 'UtilizationPercentage > 0' | ForEach-Object { @{ n=$_.Name; u=$_.UtilizationPercentage } })
    $o.gmem=@(Q Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory @('Name','DedicatedUsage') | ForEach-Object { @{ n=$_.Name; d=$_.DedicatedUsage } })
  }
  if(F 't'){ $o.therm=@(Q Win32_PerfFormattedData_Counters_ThermalZoneInformation @('Name','Temperature','HighPrecisionTemperature') | ForEach-Object { @{ n=$_.Name; k=$_.Temperature; h=$_.HighPrecisionTemperature } }) }
  if(F 'd'){ $o.disk=@(Q Win32_PerfFormattedData_PerfDisk_PhysicalDisk @('Name','DiskReadBytesPersec','DiskWriteBytesPersec') "Name='_Total'" | ForEach-Object { @{ n=$_.Name; r=$_.DiskReadBytesPersec; w=$_.DiskWriteBytesPersec } }) }
  if(F 'n'){ $o.net=@(Q Win32_PerfFormattedData_Tcpip_NetworkInterface @('Name','BytesReceivedPersec','BytesSentPersec') | ForEach-Object { @{ n=$_.Name; rx=$_.BytesReceivedPersec; tx=$_.BytesSentPersec } }) }
  if(F 'v'){ $o.vols=@(Q Win32_LogicalDisk @('DeviceID','FileSystem','Size','FreeSpace') 'DriveType=3' | ForEach-Object { @{ d=$_.DeviceID; f=$_.FileSystem; s=$_.Size; u=$_.FreeSpace } }) }
  if(F 's'){ $o.dtemps=@(Get-PhysicalDisk | ForEach-Object { $r=$_ | Get-StorageReliabilityCounter; if($r -and $r.Temperature){ @{ n=$_.FriendlyName; t=$r.Temperature } } }) }
  if(F 'p'){ $o.procs=@(Get-Process | Where-Object { $_.Path } | ForEach-Object { $_.Path }) }
  [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress -Depth 5))
  $i++
}
`;


export interface NvidiaReading {
  name: string;
  load: number | null;
  tempC: number | null;
  vramUsedMB: number | null;
  vramTotalMB: number | null;
  powerW: number | null;
  fanPct: number | null;
  coreMHz: number | null;
}

export const NVIDIA_QUERY = 'name,temperature.gpu,utilization.gpu,memory.used,memory.total,power.draw,fan.speed,clocks.gr';

/** Ligne CSV « sans unités » de nvidia-smi ; « [N/A] » ou « [Not Supported] » devient null. */
export function parseNvidiaLine(line: string): NvidiaReading | null {
  const p = line.split(',').map((x) => x.trim());
  if (p.length < 8 || !p[0]) return null;
  const f = (s: string | undefined): number | null => {
    if (!s || /\[|n\/a|not supported/i.test(s)) return null;
    const x = Number(s);
    return Number.isFinite(x) ? x : null;
  };
  return { name: p[0], tempC: f(p[1]), load: f(p[2]), vramUsedMB: f(p[3]), vramTotalMB: f(p[4]), powerW: f(p[5]), fanPct: f(p[6]), coreMHz: f(p[7]) };
}


export interface NativeStatus {
  platform: boolean;
  probe: boolean;
  nvidia: boolean;
  /** Raison de l'absence de sonde ou de NVIDIA, affichée telle quelle. */
  notes: string[];
}

type Spawn = typeof spawn;

const FRESH_THERMAL_MS = 15_000;
const FRESH_SMART_MS = 600_000;
const FRESH_VOLS_MS = 150_000;
/** Écart minimal entre deux lectures de la zone thermique ACPI (sonde coûteuse). */
export const THERMAL_MIN_MS = 5_000;
/** Températures SMART : changent lentement et coûtent un vrai appel de stockage → toutes les 5 min. */
export const SMART_MIN_MS = 300_000;
/** Volumes : toutes les 60 s. */
export const VOLS_MIN_MS = 60_000;

interface Held<T> { v: T; at: number }

export class NativeSource {
  private nv: NvidiaReading | null = null;
  private nvAt = 0;
  private nvMissing = false;
  private smiAt = 0;
  private probe: ChildProcess | null = null;
  private smi: ChildProcess | null = null;
  private notes: string[] = [];
  private lastErr = '';
  private ticker: NodeJS.Timeout | null = null;
  private idleKill: NodeJS.Timeout | null = null;
  private inflight = false;
  private inflightAt = 0;
  private paceMs = 1000;
  private needs: Needs = ALL_NEEDS;
  private laptop: boolean | null = null;
  private thermalOff = true;
  private lastT = 0;
  private lastS = 0;
  private lastV = 0;
  private lineAt = 0;
  private procWaiters: { resolve: (p: string[]) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }[] = [];
  private held = {
    freq: { v: null, at: 0 } as Held<number | null>,
    gpu: { v: [], at: 0 } as Held<ProbeGpu[]>,
    thermal: { v: [], at: 0 } as Held<NativeSnapshot['thermal']>,
    disk: { v: null, at: 0 } as Held<NativeSnapshot['diskIO']>,
    net: { v: null, at: 0 } as Held<NativeSnapshot['net']>,
    smart: { v: null, at: 0 } as Held<NativeSnapshot['diskTemps']>,
    vols: { v: null, at: 0 } as Held<NonNullable<NativeSnapshot['vols']> | null>,
  };
  /** Une sonde en pause reste chargée en mémoire ce temps-là (évite de relancer PowerShell à chaque retour de la fenêtre). */
  static keepWarmMs = 10 * 60_000;

  constructor(
    private opts: { isWindows: boolean; spawn?: Spawn; nvidiaPaths?: string[]; ppid?: number } = { isWindows: process.platform === 'win32' },
  ) {}

  get running(): boolean {
    return this.probe !== null;
  }

  /** PC portable détecté par la sonde (null tant qu'elle n'a pas répondu). */
  get isLaptop(): boolean | null {
    return this.laptop;
  }

  /**
   * Dernière mesure assemblée. Chaque groupe n'est rendu que s'il est assez récent : un groupe que la page ouverte ne
   * demande pas n'est plus lu, donc il apparaît « non mesuré » plutôt qu'avec une vieille valeur.
   */
  latest(now = Date.now()): { snap: NativeSnapshot; nvidia: NvidiaReading | null } | null {
    if (!this.probe || !this.lineAt) return null;
    const lim = Math.max(3000, this.paceMs * 2 + 1000);
    const h = this.held;
    const ok = (x: Held<unknown>, l = lim) => x.at > 0 && now - x.at <= l;
    return {
      snap: {
        at: this.lineAt,
        freqMHz: ok(h.freq) ? h.freq.v : null,
        gpus: ok(h.gpu) ? h.gpu.v : [],
        thermal: ok(h.thermal, FRESH_THERMAL_MS) ? h.thermal.v : [],
        diskIO: ok(h.disk) ? h.disk.v : null,
        net: ok(h.net) ? h.net.v : null,
        diskTemps: ok(h.smart, FRESH_SMART_MS) ? h.smart.v : null,
        vols: ok(h.vols, FRESH_VOLS_MS) ? h.vols.v : null,
      },
      nvidia: this.nv && now - this.nvAt < lim ? this.nv : null,
    };
  }

  status(): NativeStatus {
    return { platform: this.opts.isWindows, probe: this.running && this.lineAt > 0, nvidia: this.nv !== null, notes: [...this.notes, ...(this.lastErr ? [this.lastErr] : [])] };
  }

  /** Rythme des mesures de la sonde (ms) : suit celui de l'échantillonneur (fenêtre active ou non). */
  setPace(ms: number): void {
    if (ms <= 0) return;
    this.paceMs = ms;
    if (this.ticker) this.armTicker();
  }

  /** Sondes utiles aux pages ouvertes (voir needs.ts). Démarre ou coupe nvidia-smi en conséquence. */
  setNeeds(n: Needs): void {
    this.needs = n;
    if (!this.ticker) return;
    const want = n.gpu || n.gpuTemp;
    if (want && !this.smi) this.startNvidia(this.opts.spawn ?? spawn);
    if (!want && this.smi) {
      try { this.smi.kill(); } catch { /* déjà arrêté */ }
      this.smi = null;
      this.nv = null;
    }
  }

  /** LibreHardwareMonitor fournit déjà la température CPU : la zone thermique ACPI n'est plus interrogée du tout. */
  setThermalSuppressed(on: boolean): void {
    this.thermalOff = on;
  }

  private armTicker(): void {
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = setInterval(() => this.request(), this.paceMs);
    this.ticker.unref?.();
  }

  /** Groupes à lire à cet instant : demandés par une page, non redondants, et espacés selon leur coût. */
  flags(now = Date.now()): { c: number; g: number; t: number; d: number; n: number; s: number; v: number } {
    const w = this.needs;
    const nvOk = this.nv !== null && now - this.nvAt < 3000;
    const nvPending = this.smi !== null && !this.nv && now - this.smiAt < 4000;
    const thermal = !this.thermalOff && (w.thermal === 'always' || (w.thermal === 'laptop' && this.laptop === true));
    return {
      c: w.freq ? 1 : 0,
      g: w.gpu && !nvOk && !nvPending && !this.nvPossible() ? 1 : 0,
      t: thermal && now - this.lastT >= THERMAL_MIN_MS - 100 ? 1 : 0,
      d: w.diskIO ? 1 : 0,
      n: w.net ? 1 : 0,
      s: w.smart && now - this.lastS >= SMART_MIN_MS - 100 ? 1 : 0,
      v: w.fs && now - this.lastV >= VOLS_MIN_MS - 100 ? 1 : 0,
    };
  }

  /** Vrai tant que nvidia-smi est lancé ou en cours d'essai : les compteurs GPU Windows (lourds) ne servent alors à rien. */
  private nvPossible(): boolean {
    return this.smi !== null || (!this.nvMissing && this.needs.gpu && this.smiAt === 0);
  }

  /** Demande une mesure à la sonde (sans empilement) ; saute le cycle si aucun groupe n'est à lire. */
  private request(): void {
    if (!this.probe || (this.inflight && Date.now() - this.inflightAt < 5000)) return;
    const now = Date.now();
    const f = this.flags(now);
    const first = this.lineAt === 0;
    if (!first && !(f.c || f.g || f.t || f.d || f.n || f.s || f.v)) return;
    if (f.t) this.lastT = now;
    if (f.s) this.lastS = now;
    if (f.v) this.lastV = now;
    this.inflight = true;
    this.inflightAt = now;
    try {
      this.probe.stdin?.write(JSON.stringify(f) + '\n');
    } catch {
      this.inflight = false;
    }
  }

  private ingest(l: ProbeLine, now = Date.now()): void {
    if (l.procs) {
      if (l.laptop !== null) this.laptop = l.laptop;
      const w = this.procWaiters.shift();
      if (w) { clearTimeout(w.timer); w.resolve(l.procs); }
      return;
    }
    const { snap, present } = l;
    this.lineAt = snap.at;
    if (l.laptop !== null) this.laptop = l.laptop;
    if (present.freq) this.held.freq = { v: snap.freqMHz, at: now };
    if (present.gpu) this.held.gpu = { v: snap.gpus, at: now };
    if (present.thermal) this.held.thermal = { v: snap.thermal, at: now };
    if (present.disk) this.held.disk = { v: snap.diskIO, at: now };
    if (present.net) this.held.net = { v: snap.net, at: now };
    if (present.smart) this.held.smart = { v: snap.diskTemps, at: now };
    if (present.vols) this.held.vols = { v: snap.vols ?? null, at: now };
  }

  /** Reprise : la sonde PowerShell n'est lancée qu'une fois ; ensuite elle est simplement réveillée. */
  start(): void {
    if (!this.opts.isWindows) return;
    if (this.idleKill) clearTimeout(this.idleKill);
    this.idleKill = null;
    const wantNv = this.needs.gpu || this.needs.gpuTemp;
    const had = this.probe !== null;
    this.ensureProbe();
    this.inflight = false;
    this.armTicker();
    this.request();
    if (!this.smi && wantNv) this.startNvidia(this.opts.spawn ?? spawn);
    void had;
  }

  /** Lance la sonde PowerShell si elle n'existe pas encore (une seule fois ; sans mesures périodiques). */
  private ensureProbe(): void {
    if (this.probe) return;
    const sp = this.opts.spawn ?? spawn;
    this.notes = [];
    const child = sp('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(PROBE_SCRIPT, 'utf16le').toString('base64')], {
      windowsHide: true,
      env: { ...process.env, AURA_PPID: String(this.opts.ppid ?? process.pid) },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.probe = child;
    this.inflight = false;
    child.stdin?.on('error', () => undefined);
    let buf = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (d: string) => {
      buf += d;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const l = parseProbePartial(buf.slice(0, i).trim());
        buf = buf.slice(i + 1);
        if (l) {
          this.ingest(l);
          this.inflight = false;
        }
      }
      if (buf.length > 1_000_000) buf = '';
    });
    child.stderr?.on('data', (d: Buffer) => (this.lastErr = `Sonde Windows : ${d.toString().trim().slice(0, 200)}`));
    child.on('exit', () => {
      if (this.probe === child) { this.probe = null; this.inflight = false; if (this.ticker) { clearInterval(this.ticker); this.ticker = null; } }
    });
    child.on('error', (e) => {
      this.lastErr = `Sonde Windows non lancée : ${e.message}`;
      if (this.probe === child) this.probe = null;
    });
  }

  /**
   * Chemins des exécutables en cours, lus par la sonde déjà chargée (Get-Process) : bien moins coûteux que de relancer
   * un PowerShell complet à chaque sondage (temps de jeu). Hors Windows : refusé (l'appelant a son propre repli).
   */
  processPaths(): Promise<string[]> {
    if (!this.opts.isWindows) return Promise.reject(new Error('Sonde Windows indisponible.'));
    this.ensureProbe();
    if (!this.ticker) {
      if (this.idleKill) clearTimeout(this.idleKill);
      this.idleKill = setTimeout(() => this.dispose(), NativeSource.keepWarmMs);
      this.idleKill.unref?.();
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.procWaiters = this.procWaiters.filter((w) => w.timer !== timer);
        reject(new Error('La sonde n’a pas répondu.'));
      }, 20_000);
      this.procWaiters.push({ resolve, reject, timer });
      try {
        this.probe?.stdin?.write(JSON.stringify({ c: 0, g: 0, t: 0, d: 0, n: 0, s: 0, v: 0, p: 1 }) + '\n');
      } catch (e) {
        clearTimeout(timer);
        this.procWaiters.pop();
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  }

  private startNvidia(sp: Spawn): void {
    if (this.nvMissing) return;
    this.smiAt = Date.now();
    const exes = this.opts.nvidiaPaths ?? [
      'nvidia-smi',
      `${process.env['SystemRoot'] ?? 'C:\\Windows'}\\System32\\nvidia-smi.exe`,
      `${process.env['ProgramFiles'] ?? 'C:\\Program Files'}\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe`,
    ];
    const tryNext = (idx: number): void => {
      const exe = exes[idx];
      if (!exe) {
        this.nvMissing = true;
        this.smi = null;
        this.notes.push('nvidia-smi introuvable : pas de GPU NVIDIA (ou pilote sans outil) — température/puissance GPU indisponibles.');
        return;
      }
      const child = sp(exe, [`--query-gpu=${NVIDIA_QUERY}`, '--format=csv,noheader,nounits', '-lms', '1000'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      let got = false;
      let buf = '';
      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (d: string) => {
        buf += d;
        let i: number;
        while ((i = buf.indexOf('\n')) >= 0) {
          const r = parseNvidiaLine(buf.slice(0, i));
          buf = buf.slice(i + 1);
          if (r) {
            got = true;
            this.nv = r;
            this.nvAt = Date.now();
          }
        }
      });
      child.on('error', () => tryNext(idx + 1));
      child.on('exit', () => {
        if (this.smi === child) this.smi = null;
        if (!got) tryNext(idx + 1);
      });
      this.smi = child;
    };
    tryNext(0);
  }

  /** Pause : plus aucune mesure ni nvidia-smi ; la sonde reste endormie (0 % CPU) et est vraiment arrêtée après keepWarmMs. */
  stop(): void {
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
    try { this.smi?.kill(); } catch { /* déjà arrêté */ }
    this.smi = null;
    this.nv = null;
    if (this.probe && !this.idleKill) {
      this.idleKill = setTimeout(() => this.dispose(), NativeSource.keepWarmMs);
      this.idleKill.unref?.();
    }
  }

  /** Arrêt complet (fermeture de l'application, ou pause longue). */
  dispose(): void {
    if (this.ticker) clearInterval(this.ticker);
    if (this.idleKill) clearTimeout(this.idleKill);
    this.ticker = null;
    this.idleKill = null;
    for (const c of [this.probe, this.smi]) {
      try {
        c?.stdin?.end();
        c?.kill();
      } catch {
        /* déjà arrêté */
      }
    }
    this.probe = null;
    this.smi = null;
    this.held = { freq: { v: null, at: 0 }, gpu: { v: [], at: 0 }, thermal: { v: [], at: 0 }, disk: { v: null, at: 0 }, net: { v: null, at: 0 }, smart: { v: null, at: 0 }, vols: { v: null, at: 0 } };
    this.nv = null;
    this.inflight = false;
    this.lineAt = 0;
    this.laptop = null;
    this.smiAt = 0;
    this.nvMissing = false;
  }
}

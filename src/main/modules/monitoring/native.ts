import { spawn, type ChildProcess } from 'node:child_process';
import { cpus } from 'node:os';













export type CpuTimes = { idle: number; total: number }[];

export function readCpuTimes(): CpuTimes {
  return cpus().map((c) => {
    const t = c.times;
    return { idle: t.idle, total: t.user + t.nice + t.sys + t.idle + t.irq };
  });
}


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
  
  load: number;
  
  vramUsedMB: number | null;
}

export interface NativeSnapshot {
  at: number;
  freqMHz: number | null;
  gpus: ProbeGpu[];
  thermal: { name: string; tempC: number }[];
  diskIO: { readBps: number; writeBps: number } | null;
  net: { iface: string; rxBps: number; txBps: number } | null;
  
  diskTemps: { name: string; tempC: number }[] | null;
}

const arr = <T>(v: T | T[] | null | undefined): T[] => (v === null || v === undefined ? [] : Array.isArray(v) ? v : [v]);
const n = (v: unknown): number | null => {
  const x = typeof v === 'string' ? Number(v) : v;
  return typeof x === 'number' && Number.isFinite(x) ? x : null;
};

const ENG = /luid_(0x[0-9a-f]+_0x[0-9a-f]+)_phys_\d+_eng_\d+_engtype_(.+)$/i;
const MEM = /luid_(0x[0-9a-f]+_0x[0-9a-f]+)_phys_\d+/i;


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


export function mainGpu(gpus: ProbeGpu[]): ProbeGpu | null {
  return [...gpus].sort((a, b) => (b.vramUsedMB ?? 0) - (a.vramUsedMB ?? 0) || b.load - a.load)[0] ?? null;
}


export function avgFreqMHz(rows: { n: string; p: number | null; f: number | null }[]): number | null {
  const v = rows
    .filter((r) => /^\d+,\d+$/.test(r.n ?? '') && r.p !== null && r.f !== null && r.f > 0)
    .map((r) => (r.f! * r.p!) / 100);
  return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null;
}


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
    .filter((t) => Number.isFinite(t.tempC) && t.tempC > 0 && t.tempC < 150); 
  const disk = arr(o['disk'] as Record<string, unknown>[]).find((r) => r['n'] === '_Total');
  const nets = arr(o['net'] as Record<string, unknown>[])
    .filter((r) => !/loopback|isatap|teredo|pseudo/i.test(String(r['n'] ?? '')))
    .map((r) => ({ iface: String(r['n']), rxBps: n(r['rx']) ?? 0, txBps: n(r['tx']) ?? 0 }))
    .sort((a, b) => b.rxBps + b.txBps - (a.rxBps + a.txBps));
  const dt = o['dtemps'];
  return {
    at: n(o['at'])!,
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


export const PROBE_SCRIPT = `
$ErrorActionPreference='SilentlyContinue'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$ppid=[int]$env:AURA_PPID
function Q($c,[string[]]$p){ Get-CimInstance -ClassName $c -Property $p }
$i=0; $dt=$null
while($true){
  $sw=[Diagnostics.Stopwatch]::StartNew()
  if($ppid -gt 0 -and -not (Get-Process -Id $ppid)){ break }
  if($i % 15 -eq 0){
    $dt=@(Get-PhysicalDisk | ForEach-Object { $r=$_ | Get-StorageReliabilityCounter; if($r -and $r.Temperature){ @{ n=$_.FriendlyName; t=$r.Temperature } } })
  }
  $o=[ordered]@{
    at=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    cpu=@(Q Win32_PerfFormattedData_Counters_ProcessorInformation @('Name','PercentProcessorPerformance','ProcessorFrequency') | ForEach-Object { @{ n=$_.Name; p=$_.PercentProcessorPerformance; f=$_.ProcessorFrequency } })
    gpu=@(Q Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine @('Name','UtilizationPercentage') | Where-Object { $_.UtilizationPercentage -gt 0 } | ForEach-Object { @{ n=$_.Name; u=$_.UtilizationPercentage } })
    gmem=@(Q Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory @('Name','DedicatedUsage') | ForEach-Object { @{ n=$_.Name; d=$_.DedicatedUsage } })
    therm=@(Q Win32_PerfFormattedData_Counters_ThermalZoneInformation @('Name','Temperature','HighPrecisionTemperature') | ForEach-Object { @{ n=$_.Name; k=$_.Temperature; h=$_.HighPrecisionTemperature } })
    disk=@(Q Win32_PerfFormattedData_PerfDisk_PhysicalDisk @('Name','DiskReadBytesPersec','DiskWriteBytesPersec') | Where-Object { $_.Name -eq '_Total' } | ForEach-Object { @{ n=$_.Name; r=$_.DiskReadBytesPersec; w=$_.DiskWriteBytesPersec } })
    net=@(Q Win32_PerfFormattedData_Tcpip_NetworkInterface @('Name','BytesReceivedPersec','BytesSentPersec') | ForEach-Object { @{ n=$_.Name; rx=$_.BytesReceivedPersec; tx=$_.BytesSentPersec } })
  }
  if($dt -ne $null){ $o.dtemps=$dt }
  [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress -Depth 5))
  $i++
  $w=1000-[int]$sw.ElapsedMilliseconds; if($w -lt 100){ $w=100 }
  Start-Sleep -Milliseconds $w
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
  
  notes: string[];
}

type Spawn = typeof spawn;

export class NativeSource {
  private snap: NativeSnapshot | null = null;
  private nv: NvidiaReading | null = null;
  private nvAt = 0;
  private probe: ChildProcess | null = null;
  private smi: ChildProcess | null = null;
  private notes: string[] = [];
  private lastErr = '';

  constructor(
    private opts: { isWindows: boolean; spawn?: Spawn; nvidiaPaths?: string[]; ppid?: number } = { isWindows: process.platform === 'win32' },
  ) {}

  get running(): boolean {
    return this.probe !== null;
  }

  
  latest(now = Date.now()): { snap: NativeSnapshot; nvidia: NvidiaReading | null } | null {
    if (!this.snap || now - this.snap.at > 3000) return null;
    return { snap: this.snap, nvidia: this.nv && now - this.nvAt < 3000 ? this.nv : null };
  }

  status(): NativeStatus {
    return { platform: this.opts.isWindows, probe: this.running && this.snap !== null, nvidia: this.nv !== null, notes: [...this.notes, ...(this.lastErr ? [this.lastErr] : [])] };
  }

  start(): void {
    if (!this.opts.isWindows || this.probe) return;
    const sp = this.opts.spawn ?? spawn;
    this.notes = [];
    const child = sp('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(PROBE_SCRIPT, 'utf16le').toString('base64')], {
      windowsHide: true,
      env: { ...process.env, AURA_PPID: String(this.opts.ppid ?? process.pid) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.probe = child;
    let buf = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (d: string) => {
      buf += d;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const s = parseProbeLine(buf.slice(0, i).trim());
        buf = buf.slice(i + 1);
        if (s) this.snap = s;
      }
      if (buf.length > 1_000_000) buf = '';
    });
    child.stderr?.on('data', (d: Buffer) => (this.lastErr = `Sonde Windows : ${d.toString().trim().slice(0, 200)}`));
    child.on('exit', () => {
      if (this.probe === child) this.probe = null;
    });
    child.on('error', (e) => {
      this.lastErr = `Sonde Windows non lancée : ${e.message}`;
      if (this.probe === child) this.probe = null;
    });
    this.startNvidia(sp);
  }

  private startNvidia(sp: Spawn): void {
    const exes = this.opts.nvidiaPaths ?? [
      'nvidia-smi',
      `${process.env['SystemRoot'] ?? 'C:\\Windows'}\\System32\\nvidia-smi.exe`,
      `${process.env['ProgramFiles'] ?? 'C:\\Program Files'}\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe`,
    ];
    const tryNext = (idx: number): void => {
      const exe = exes[idx];
      if (!exe) {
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

  stop(): void {
    for (const c of [this.probe, this.smi]) {
      try {
        c?.kill();
      } catch {
        /* déjà arrêté */
      }
    }
    this.probe = null;
    this.smi = null;
    this.snap = null;
    this.nv = null;
  }
}

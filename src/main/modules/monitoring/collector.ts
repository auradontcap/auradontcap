import { freemem, totalmem } from 'node:os';
import si from 'systeminformation';
import type { MetricsSample, Reading, StaticSystemInfo } from '../../../shared/types';
import type { LhmParsed } from './lhm';
import { CpuMeter, mainGpu, type NativeSource } from './native';
import { ALL_NEEDS, type Needs } from './needs';

const meter = new CpuMeter();

/**
 * Mémoire à durée de vie par source : sous Windows, systeminformation lance PowerShell/nvidia-smi pour certaines mesures
 * (carte graphique, températures, disques). Les interroger toutes les 2 s fait ramer le PC ; on les rafraîchit moins souvent.
 */
export function ttl<T>(fn: () => Promise<T>, ms: number, now: () => number = Date.now): () => Promise<T> {
  let at = -Infinity;
  let value: Promise<T> | null = null;
  return () => {
    if (!value || now() - at >= ms) {
      at = now();
      const p = fn();
      value = p;
      p.catch(() => {
        if (value === p) at = -Infinity; // un échec ne reste pas en mémoire
      });
    }
    return value;
  };
}
const cached = {
  temp: ttl(() => si.cpuTemperature(), 8_000),
  speed: ttl(() => si.cpuCurrentSpeed(), 5_000),
  /** Données statiques de la carte graphique (nom, modèle, VRAM totale) : jamais relues avant 10 minutes. */
  gfxStatic: ttl(() => si.graphics(), 600_000),
  /** Repli uniquement (sonde native indisponible) : charge/VRAM GPU dynamiques via systeminformation. */
  gfxLive: ttl(() => si.graphics(), 10_000),
  fs: ttl(() => si.fsSize(), 120_000),
  iface: ttl(() => si.networkInterfaceDefault(), 60_000),
};

/** Mémoire lue directement par Node.js (aucun processus externe). Valeurs en octets. */
export function readMem(): { totalB: number; usedB: number; availableB: number } {
  const total = totalmem();
  const available = Math.min(freemem(), total);
  return { totalB: total, usedB: total - available, availableB: available };
}

const unavailable = <T>(reason: string): Reading<T> => ({ ok: false, reason });
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/**
 * Collecte réelle via systeminformation. Un capteur absent devient { ok:false, reason }
 * et n'est jamais remplacé par une valeur factice.
 */
export async function collectSample(readLhm?: () => Promise<Reading<LhmParsed>>, native?: NativeSource, needs: () => Needs = () => ALL_NEEDS): Promise<MetricsSample> {
  let nat = native?.latest() ?? null;
  for (let i = 0; !nat && native?.running && i < 80; i++) {
    await new Promise((r) => setTimeout(r, 100));
    nat = native.latest();
  }
  if (nat) return collectNative(nat, readLhm, native!, needs());
  const [lhm, load, temp, speed, gfx, fs, fsio, nets, defIface] = await Promise.all([
    readLhm ? readLhm() : Promise.resolve(unavailable<LhmParsed>('LibreHardwareMonitor non configuré.')),
    si.currentLoad().catch(() => null),
    cached.temp().catch(() => null),
    cached.speed().catch(() => null),
    cached.gfxLive().catch(() => null),
    cached.fs().catch(() => []),
    si.fsStats().catch(() => null),
    si.networkStats().catch(() => []),
    cached.iface().catch(() => ''),
  ]);

  const cpuTemp = num(temp?.main);
  const ctrl = gfx?.controllers?.find((c) => /nvidia|amd|radeon|intel/i.test(`${c.vendor} ${c.model}`)) ?? gfx?.controllers?.[0];
  const nvidia = gfx?.controllers?.find((c) => /nvidia/i.test(`${c.vendor} ${c.model}`));
  const g = nvidia ?? ctrl;

  const net = nets.find((n) => n.iface === defIface) ?? nets[0];

  return {
    t: Date.now(),
    cpu: {
      load: Math.round((load?.currentLoad ?? 0) * 10) / 10,
      perCore: (load?.cpus ?? []).map((c) => Math.round(c.load * 10) / 10),
      speedGHz: (num(speed?.avg) ?? 0) > 0 ? num(speed?.avg) : null,
      tempC:
        lhm.ok && lhm.value.cpuTempC !== null
          ? { ok: true, value: lhm.value.cpuTempC }
          : cpuTemp !== null
            ? { ok: true, value: cpuTemp }
            : unavailable(lhm.ok ? 'LibreHardwareMonitor ne renvoie aucune température CPU pour cette machine.' : lhm.reason),
      powerW:
        lhm.ok && lhm.value.cpuPowerW !== null
          ? { ok: true, value: lhm.value.cpuPowerW }
          : unavailable(lhm.ok ? 'LibreHardwareMonitor ne renvoie pas la consommation CPU pour cette machine.' : lhm.reason),
    },
    mem: readMem(),
    gpu: g
      ? {
          ok: true,
          value: {
            name: g.model,
            load: num(g.utilizationGpu),
            tempC: num(g.temperatureGpu) ?? (lhm.ok ? lhm.value.gpuTempC : null),
            vramUsedMB: num(g.memoryUsed),
            vramTotalMB: num(g.memoryTotal) ?? num(g.vram),
            powerW: num(g.powerDraw) ?? (lhm.ok ? lhm.value.gpuPowerW : null),
            fanPct: num(g.fanSpeed),
            coreMHz: num(g.clockCore),
          },
        }
      : lhm.ok && lhm.value.gpuName
        ? {
            ok: true,
            value: { name: lhm.value.gpuName, load: null, tempC: lhm.value.gpuTempC, vramUsedMB: null, vramTotalMB: null, powerW: lhm.value.gpuPowerW, fanPct: null, coreMHz: null },
          }
        : unavailable('Aucun GPU détecté.'),
    disks: fs.filter((d) => d.size > 0).map((d) => ({ mount: d.mount, fs: d.fs, sizeB: d.size, usedB: d.used, usePct: Math.round(d.use * 10) / 10 })),
    diskIO:
      fsio && num(fsio.rx_sec) !== null && num(fsio.wx_sec) !== null
        ? { ok: true, value: { readBps: fsio.rx_sec ?? 0, writeBps: fsio.wx_sec ?? 0 } }
        : unavailable('Débit disque indisponible (première mesure ou non supporté sur cette configuration).'),
    net:
      net && num(net.rx_sec) !== null && num(net.tx_sec) !== null
        ? { ok: true, value: { iface: net.iface, rxBps: net.rx_sec ?? 0, txBps: net.tx_sec ?? 0 } }
        : unavailable('Débit réseau indisponible (première mesure ou aucune interface active).'),
    hw: lhm.ok ? { ok: true, value: lhm.value.hw } : { ok: false, reason: lhm.reason },
    source: { native: false, notes: native ? native.status().notes : [] },
  };
}

type Nat = NonNullable<ReturnType<NativeSource['latest']>>;

/** Collecte « tout natif » : aucune interrogation lente, tout est lu à l'instant de l'échantillon. */
async function collectNative(nat: Nat, readLhm: (() => Promise<Reading<LhmParsed>>) | undefined, src: NativeSource, w: Needs): Promise<MetricsSample> {
  const { snap, nvidia } = nat;
  const gpuWanted = w.gpu || w.gpuTemp;
  const notShown = 'Non mesuré : aucune page ouverte ne l’affiche.';
  const [lhm, fs, gfx] = await Promise.all([
    readLhm && w.lhm ? readLhm() : Promise.resolve(unavailable<LhmParsed>(readLhm ? notShown : 'LibreHardwareMonitor non utilisé.')),
    w.fs && !snap.vols ? cached.fs().catch(() => []) : Promise.resolve([]),
    gpuWanted && !nvidia?.name ? cached.gfxStatic().catch(() => null) : Promise.resolve(null),
  ]);
  let load = meter.read();
  if (!load) {
    await new Promise((r) => setTimeout(r, 300)); // premier relevé : il faut deux points pour mesurer une charge
    load = meter.read();
  }
  if (!load) load = { load: 0, perCore: [] };
  const lhmTemp = lhm.ok ? lhm.value.cpuTempC : null;
  src.setThermalSuppressed(lhmTemp !== null);
  const zone = snap.thermal.length ? [...snap.thermal].sort((a, b) => b.tempC - a.tempC)[0]! : null;
  const gpuP = mainGpu(snap.gpus);
  const ctrl = gfx?.controllers?.find((c) => /nvidia/i.test(`${c.vendor} ${c.model}`)) ?? gfx?.controllers?.find((c) => !/basic|microsoft/i.test(c.model)) ?? gfx?.controllers?.[0];
  const gpuName = nvidia?.name ?? ctrl?.model ?? null;
  const storage = [...(snap.diskTemps ?? []).map((d) => ({ name: d.name, tempC: d.tempC }))];
  if (lhm.ok) for (const d of lhm.value.hw.storage) if (!storage.some((x) => x.name === d.name)) storage.push(d);
  const noZone =
    src.isLaptop === false && w.thermal !== 'always'
      ? 'Sur un PC fixe, la zone thermique Windows (qui n’est pas la température du cœur) n’est lue que dans Matériel et Surveillance. Pour la vraie température du cœur, utilise LibreHardwareMonitor.'
      : 'Windows n’expose pas de zone thermique sur cette machine : la température du cœur exige un pilote capteur (non fourni).';
  return {
    t: Date.now(),
    cpu: {
      load: load.load,
      perCore: load.perCore,
      speedGHz: snap.freqMHz !== null ? Math.round(snap.freqMHz / 10) / 100 : null,
      tempC: lhmTemp !== null ? { ok: true, value: lhmTemp } : zone ? { ok: true, value: zone.tempC } : unavailable(noZone),
      tempSource: lhmTemp !== null ? 'LibreHardwareMonitor' : zone ? `Zone thermique ACPI « ${zone.name} » (approximation, pas la température du cœur)` : undefined,
      powerW: lhm.ok && lhm.value.cpuPowerW !== null ? { ok: true, value: lhm.value.cpuPowerW } : unavailable('La consommation CPU n’est pas exposée par Windows sans pilote capteur.'),
    },
    mem: readMem(),
    gpu: gpuName
      ? {
          ok: true,
          value: {
            name: gpuName,
            load: nvidia?.load ?? (gpuP ? gpuP.load : null),
            tempC: nvidia?.tempC ?? (lhm.ok ? lhm.value.gpuTempC : null),
            vramUsedMB: nvidia?.vramUsedMB ?? gpuP?.vramUsedMB ?? null,
            vramTotalMB: nvidia?.vramTotalMB ?? num(ctrl?.memoryTotal) ?? num(ctrl?.vram),
            powerW: nvidia?.powerW ?? (lhm.ok ? lhm.value.gpuPowerW : null),
            fanPct: nvidia?.fanPct ?? null,
            coreMHz: nvidia?.coreMHz ?? null,
          },
        }
      : unavailable(gpuWanted ? 'Aucun GPU détecté.' : notShown),
    disks: snap.vols ?? fs.filter((d) => d.size > 0).map((d) => ({ mount: d.mount, fs: d.fs, sizeB: d.size, usedB: d.used, usePct: Math.round(d.use * 10) / 10 })),
    diskIO: snap.diskIO ? { ok: true, value: snap.diskIO } : unavailable(w.diskIO ? 'Compteur de disque non disponible.' : notShown),
    net: snap.net ? { ok: true, value: snap.net } : unavailable(w.net ? 'Aucune interface réseau active.' : notShown),
    hw: storage.length || (lhm.ok && (lhm.value.hw.fans.length || lhm.value.hw.board.length))
      ? { ok: true, value: { storage, fans: lhm.ok ? lhm.value.hw.fans : [], board: lhm.ok ? lhm.value.hw.board : [] } }
      : { ok: false, reason: w.smart ? 'Aucune température de disque exposée (SMART nécessite parfois les droits administrateur).' : notShown },
    source: { native: true, notes: src.status().notes },
  };
}

export async function collectStatic(): Promise<StaticSystemInfo> {
  const [os, cpu, board, bios, memLayout, gfx, disks] = await Promise.all([
    si.osInfo(),
    si.cpu(),
    si.baseboard().catch(() => null),
    si.bios().catch(() => null),
    si.memLayout().catch(() => []),
    si.graphics().catch(() => null),
    si.diskLayout().catch(() => []),
  ]);
  const modules = memLayout.length
    ? memLayout.map((m) => `${Math.round(m.size / 2 ** 30)} Go ${m.type || ''} ${m.clockSpeed ? m.clockSpeed + ' MHz' : ''}`.trim()).join(' + ')
    : 'Non détecté';
  return {
    os: `${os.distro} ${os.release} (build ${os.build || 'n/a'})`,
    cpu: `${cpu.manufacturer} ${cpu.brand}`,
    cores: cpu.physicalCores,
    threads: cpu.cores,
    motherboard: board ? `${board.manufacturer} ${board.model}`.trim() : 'Non détecté',
    bios: bios ? `${bios.vendor} ${bios.version}` : 'Non détecté',
    ramModules: modules,
    gpus: (gfx?.controllers ?? []).map((c) => `${c.model}${c.vram ? ` (${c.vram} Mo)` : ''}`),
    disks: disks.map((d) => ({ name: d.name, type: d.type, sizeB: d.size, smart: d.smartStatus || 'inconnu' })),
  };
}

export function summarizeForAi(s: MetricsSample): string {
  const gb = (b: number) => (b / 2 ** 30).toFixed(1);
  const lines = [
    `CPU : charge ${s.cpu.load}%` + (s.cpu.tempC.ok ? `, ${s.cpu.tempC.value} °C` : ', température indisponible'),
    `RAM : ${gb(s.mem.usedB)} / ${gb(s.mem.totalB)} Go utilisés`,
  ];
  if (s.gpu.ok) {
    const v = s.gpu.value;
    lines.push(
      `GPU : ${v.name}` +
        (v.load !== null ? `, charge ${v.load}%` : '') +
        (v.tempC !== null ? `, ${v.tempC} °C` : '') +
        (v.vramUsedMB !== null && v.vramTotalMB !== null ? `, VRAM ${v.vramUsedMB}/${v.vramTotalMB} Mo` : ''),
    );
  }
  if (s.hw.ok) for (const d of s.hw.value.storage) lines.push(`Température ${d.name} : ${d.tempC} °C`);
  for (const d of s.disks) lines.push(`Disque ${d.mount} : ${d.usePct}% utilisé (${gb(d.usedB)} / ${gb(d.sizeB)} Go)`);
  return lines.join('\n');
}

import si from 'systeminformation';
import type { MetricsSample, Reading, StaticSystemInfo } from '../../../shared/types';
import type { LhmParsed } from './lhm';
import { CpuMeter, mainGpu, type NativeSource } from './native';

const meter = new CpuMeter();





export function ttl<T>(fn: () => Promise<T>, ms: number, now: () => number = Date.now): () => Promise<T> {
  let at = -Infinity;
  let value: Promise<T> | null = null;
  return () => {
    if (!value || now() - at >= ms) {
      at = now();
      const p = fn();
      value = p;
      p.catch(() => {
        if (value === p) at = -Infinity; 
      });
    }
    return value;
  };
}
const cached = {
  temp: ttl(() => si.cpuTemperature(), 8_000),
  speed: ttl(() => si.cpuCurrentSpeed(), 5_000),
  gfx: ttl(() => si.graphics(), 6_000),
  fs: ttl(() => si.fsSize(), 30_000),
  iface: ttl(() => si.networkInterfaceDefault(), 60_000),
};

const unavailable = <T>(reason: string): Reading<T> => ({ ok: false, reason });
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);





export async function collectSample(readLhm?: () => Promise<Reading<LhmParsed>>, native?: NativeSource): Promise<MetricsSample> {
  let nat = native?.latest() ?? null;
  
  for (let i = 0; !nat && native?.running && i < 25; i++) {
    await new Promise((r) => setTimeout(r, 100));
    nat = native.latest();
  }
  if (nat) return collectNative(nat, readLhm, native!);
  const [lhm, load, temp, speed, mem, gfx, fs, fsio, nets, defIface] = await Promise.all([
    readLhm ? readLhm() : Promise.resolve(unavailable<LhmParsed>('LibreHardwareMonitor non configuré.')),
    si.currentLoad().catch(() => null),
    cached.temp().catch(() => null),
    cached.speed().catch(() => null),
    si.mem(),
    cached.gfx().catch(() => null),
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
      // LibreHardwareMonitor est prioritaire (lit les vrais capteurs) ; sinon la valeur Windows ; sinon « indisponible » avec la raison.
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
    mem: { totalB: mem.total, usedB: mem.active ?? mem.used, availableB: mem.available },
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
            // Windows ne voit pas le GPU mais LibreHardwareMonitor oui : on n'affiche que ce qu'il fournit réellement.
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
async function collectNative(nat: Nat, readLhm: (() => Promise<Reading<LhmParsed>>) | undefined, src: NativeSource): Promise<MetricsSample> {
  const { snap, nvidia } = nat;
  const [lhm, mem, fs, gfx] = await Promise.all([
    readLhm ? readLhm() : Promise.resolve(unavailable<LhmParsed>('LibreHardwareMonitor non utilisé.')),
    si.mem(),
    cached.fs().catch(() => []),
    cached.gfx().catch(() => null),
  ]);
  let load = meter.read();
  if (!load) {
    await new Promise((r) => setTimeout(r, 300)); // premier relevé : il faut deux points pour mesurer une charge
    load = meter.read();
  }
  if (!load) load = { load: 0, perCore: [] };
  const zone = snap.thermal.length ? [...snap.thermal].sort((a, b) => b.tempC - a.tempC)[0]! : null;
  const gpuP = mainGpu(snap.gpus);
  const ctrl = gfx?.controllers?.find((c) => /nvidia/i.test(`${c.vendor} ${c.model}`)) ?? gfx?.controllers?.find((c) => !/basic|microsoft/i.test(c.model)) ?? gfx?.controllers?.[0];
  const gpuName = nvidia?.name ?? ctrl?.model ?? null;
  const lhmTemp = lhm.ok ? lhm.value.cpuTempC : null;
  const storage = [...(snap.diskTemps ?? []).map((d) => ({ name: d.name, tempC: d.tempC }))];
  if (lhm.ok) for (const d of lhm.value.hw.storage) if (!storage.some((x) => x.name === d.name)) storage.push(d);
  return {
    t: Date.now(),
    cpu: {
      load: load.load,
      perCore: load.perCore,
      speedGHz: snap.freqMHz !== null ? Math.round(snap.freqMHz / 10) / 100 : null,
      tempC: lhmTemp !== null ? { ok: true, value: lhmTemp } : zone ? { ok: true, value: zone.tempC } : unavailable('Windows n’expose pas de zone thermique sur cette machine : la température du cœur exige un pilote capteur (non fourni).'),
      tempSource: lhmTemp !== null ? 'LibreHardwareMonitor' : zone ? `Zone thermique ACPI « ${zone.name} » (approximation, pas la température du cœur)` : undefined,
      powerW: lhm.ok && lhm.value.cpuPowerW !== null ? { ok: true, value: lhm.value.cpuPowerW } : unavailable('La consommation CPU n’est pas exposée par Windows sans pilote capteur.'),
    },
    mem: { totalB: mem.total, usedB: mem.active ?? mem.used, availableB: mem.available },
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
      : unavailable('Aucun GPU détecté.'),
    disks: fs.filter((d) => d.size > 0).map((d) => ({ mount: d.mount, fs: d.fs, sizeB: d.size, usedB: d.used, usePct: Math.round(d.use * 10) / 10 })),
    diskIO: snap.diskIO ? { ok: true, value: snap.diskIO } : unavailable('Compteur de disque non disponible.'),
    net: snap.net ? { ok: true, value: snap.net } : unavailable('Aucune interface réseau active.'),
    hw: storage.length || (lhm.ok && (lhm.value.hw.fans.length || lhm.value.hw.board.length))
      ? { ok: true, value: { storage, fans: lhm.ok ? lhm.value.hw.fans : [], board: lhm.ok ? lhm.value.hw.board : [] } }
      : { ok: false, reason: 'Aucune température de disque exposée (SMART nécessite parfois les droits administrateur).' },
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

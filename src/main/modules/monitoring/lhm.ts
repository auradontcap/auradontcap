import type { HwSensors, Reading } from '../../../shared/types';

/**
 * Intégration LibreHardwareMonitor via son « Remote Web Server » (Options › Remote Web Server › Run).
 * Il expose l'arbre des capteurs en JSON sur http://127.0.0.1:8085/data.json. Rien n'est installé ni modifié :
 * AURADONTCAP se contente de lire ce que l'utilisateur a choisi d'exposer, uniquement en local.
 */

export const DEFAULT_LHM_URL = 'http://127.0.0.1:8085/data.json';

export interface LhmNode {
  Text?: string;
  Value?: string;
  SensorId?: string;
  Type?: string;
  ImageURL?: string;
  Children?: LhmNode[];
}

export interface LhmParsed {
  cpuTempC: number | null;
  cpuPowerW: number | null;
  gpuName: string | null;
  gpuTempC: number | null;
  gpuPowerW: number | null;
  hw: HwSensors;
}

/** Seules les adresses de bouclage sont acceptées : AURADONTCAP ne contacte jamais une machine distante pour ça. */
export function isLoopbackUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  } catch {
    return false;
  }
}

/** « 45,0 °C », « 1 234 RPM », « 12.5 W » → nombre. Gère la virgule décimale et les espaces insécables. */
export function parseValue(s: string | undefined): number | null {
  if (!s) return null;
  const m = /-?\d+(?:[   ]\d{3})*(?:[.,]\d+)?/.exec(s);
  if (!m) return null;
  const n = Number(m[0].replace(/[   ]/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

type Kind = 'cpu' | 'gpu' | 'storage' | 'board' | 'other';
type Type = 'temperature' | 'power' | 'fan' | 'other';

const kindFromId = (key: string): Kind => {
  if (/^(intelcpu|amdcpu|cpu)/.test(key)) return 'cpu';
  if (/^(gpu|nvidia|amdgpu|intelgpu)/.test(key)) return 'gpu';
  if (/^(nvme|hdd|ssd|storage)/.test(key)) return 'storage';
  if (/^(lpc|motherboard|mainboard|superio)/.test(key)) return 'board';
  return 'other';
};
const kindFromImage = (img: string): Kind => {
  const i = img.toLowerCase();
  if (/cpu/.test(i)) return 'cpu';
  if (/nvidia|ati|amd_gpu|gpu|intel_gpu/.test(i)) return 'gpu';
  if (/hdd|nvme|ssd/.test(i)) return 'storage';
  if (/mainboard|chip|motherboard/.test(i)) return 'board';
  return 'other';
};
const typeFromText = (t: string): Type => {
  const s = t.toLowerCase();
  if (/temp/.test(s)) return 'temperature';
  if (/power|puiss|watt/.test(s)) return 'power';
  if (/fan|vent/.test(s)) return 'fan';
  return 'other';
};

interface Leaf {
  hardware: string;
  kind: Kind;
  type: Type;
  name: string;
  value: number;
}

function collect(node: LhmNode, stack: LhmNode[], out: Leaf[]): void {
  const children = node.Children ?? [];
  if (children.length === 0) {
    const value = parseValue(node.Value);
    if (value === null || stack.length < 3) return;
    const hardwareNode = stack[2]!;
    const idParts = (node.SensorId ?? '').split('/');
    let kind: Kind = idParts[1] ? kindFromId(idParts[1]) : 'other';
    if (kind === 'other') kind = kindFromImage(hardwareNode.ImageURL ?? '');
    const idType = (idParts[3] ?? '').toLowerCase();
    const category = stack[stack.length - 1]!.Text ?? '';
    const type: Type = idType ? typeFromText(idType) : typeFromText(node.Type ?? category);
    out.push({ hardware: hardwareNode.Text ?? '', kind, type: type === 'other' ? typeFromText(category) : type, name: node.Text ?? '', value });
    return;
  }
  for (const c of children) collect(c, [...stack, node], out);
}

export function parseLhm(root: LhmNode): LhmParsed {
  const leaves: Leaf[] = [];
  collect(root, [], leaves);
  const pick = (kind: Kind, type: Type, prefs: RegExp[], fallbackFirst = true): number | null => {
    const list = leaves.filter((l) => l.kind === kind && l.type === type);
    for (const re of prefs) {
      const hit = list.find((l) => re.test(l.name));
      if (hit) return hit.value;
    }
    return fallbackFirst && list.length ? list[0]!.value : null;
  };
  const coreTemps = leaves.filter((l) => l.kind === 'cpu' && l.type === 'temperature' && /core/i.test(l.name)).map((l) => l.value);
  const cpuTempC =
    pick('cpu', 'temperature', [/package/i, /tctl|tdie/i], false) ?? (coreTemps.length ? Math.max(...coreTemps) : pick('cpu', 'temperature', []));

  const storage: HwSensors['storage'] = [];
  const seen = new Set<string>();
  for (const l of leaves) {
    if (l.kind === 'storage' && l.type === 'temperature' && !seen.has(l.hardware)) {
      seen.add(l.hardware);
      storage.push({ name: l.hardware, tempC: l.value });
    }
  }
  return {
    cpuTempC,
    cpuPowerW: pick('cpu', 'power', [/package/i]),
    gpuName: leaves.find((l) => l.kind === 'gpu')?.hardware ?? null,
    gpuTempC: pick('gpu', 'temperature', [/core/i]),
    gpuPowerW: pick('gpu', 'power', [/package|total|board|power/i]),
    hw: {
      storage,
      fans: leaves.filter((l) => l.type === 'fan').map((l) => ({ name: l.name, rpm: l.value })),
      board: leaves.filter((l) => l.kind === 'board' && l.type === 'temperature').map((l) => ({ name: l.name, tempC: l.value })),
    },
  };
}

const HELP = 'Lancez LibreHardwareMonitor en administrateur puis activez Options › Remote Web Server › Run.';

/**
 * Client avec « disjoncteur » : après un échec, on ne réessaie qu'au bout de 15 s,
 * pour que la boucle de mesure (2 s) ne soit pas ralentie quand LibreHardwareMonitor n'est pas lancé.
 */
export class LhmClient {
  private failedAt = 0;
  private lastReason = '';

  constructor(private getUrl: () => string, private retryMs = 15_000, private timeoutMs = 800) {}

  async read(): Promise<Reading<LhmParsed>> {
    if (this.failedAt && Date.now() - this.failedAt < this.retryMs) return { ok: false, reason: this.lastReason };
    const url = this.getUrl();
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(this.timeoutMs) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const parsed = parseLhm((await res.json()) as LhmNode);
      this.failedAt = 0;
      return { ok: true, value: parsed };
    } catch (e) {
      this.failedAt = Date.now();
      const why = e instanceof Error ? e.message : String(e);
      this.lastReason = `LibreHardwareMonitor injoignable sur ${url} (${why}). ${HELP}`;
      return { ok: false, reason: this.lastReason };
    }
  }

  reset(): void {
    this.failedAt = 0;
  }
}

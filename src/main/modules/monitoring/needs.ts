import type { AlertRule } from '../../../shared/types';

/**
 * Sondes réellement nécessaires, déduites des pages ouvertes (les identifiants de `mon:subscribe`) et des alertes actives.
 * Une sonde qui n'est utile à aucune page ouverte n'est pas exécutée.
 */
export interface Needs {
  /** Fréquence CPU (compteur Windows). */
  freq: boolean;
  /** Charge/VRAM GPU affichées. NVIDIA : nvidia-smi ; sinon compteurs Windows. */
  gpu: boolean;
  /** Seulement température/charge GPU pour les alertes : nvidia-smi uniquement, jamais les compteurs Windows. */
  gpuTemp: boolean;
  /** Zone thermique ACPI : « always » = vue dédiée aux températures ; « laptop » = seulement sur portable ; « none ». */
  thermal: 'always' | 'laptop' | 'none';
  /** Températures SMART des disques. */
  smart: boolean;
  diskIO: boolean;
  net: boolean;
  /** Occupation des volumes (fsSize). */
  fs: boolean;
  /** Lecture de LibreHardwareMonitor (HTTP local). */
  lhm: boolean;
}

export const NO_NEEDS: Needs = { freq: false, gpu: false, gpuTemp: false, thermal: 'none', smart: false, diskIO: false, net: false, fs: false, lhm: false };
export const ALL_NEEDS: Needs = { freq: true, gpu: true, gpuTemp: true, thermal: 'always', smart: true, diskIO: true, net: true, fs: true, lhm: true };

/** Ce que chaque page affiche (vérifié dans src/renderer/pages). La charge CPU et la RAM sont gratuites (Node.js). */
export const VIEW_NEEDS: Record<string, Partial<Needs>> = {
  home: { gpu: true, thermal: 'laptop', smart: true, fs: true, lhm: true },
  monitoring: { gpu: true, thermal: 'always', smart: true, diskIO: true, net: true, fs: true, lhm: true },
  hardware: { freq: true, gpu: true, thermal: 'always', smart: true, lhm: true },
  storage: { fs: true },
  network: { net: true },
};

const rank = { none: 0, laptop: 1, always: 2 } as const;

export function mergeNeeds(a: Needs, b: Partial<Needs>): Needs {
  const t = b.thermal ?? 'none';
  return {
    freq: a.freq || !!b.freq,
    gpu: a.gpu || !!b.gpu,
    gpuTemp: a.gpuTemp || !!b.gpuTemp,
    thermal: rank[t] > rank[a.thermal] ? t : a.thermal,
    smart: a.smart || !!b.smart,
    diskIO: a.diskIO || !!b.diskIO,
    net: a.net || !!b.net,
    fs: a.fs || !!b.fs,
    lhm: a.lhm || !!b.lhm,
  };
}

/** Besoins des alertes actives : toujours « lents » (thermique portable seulement, nvidia-smi, volumes en cache). */
export function alertNeeds(rules: AlertRule[]): Partial<Needs> {
  const on = new Set(rules.filter((r) => r.enabled).map((r) => r.metric));
  return {
    thermal: on.has('cpu.temp') ? 'laptop' : 'none',
    gpuTemp: on.has('gpu.temp') || on.has('gpu.load'),
    fs: on.has('disk.usePct'),
    lhm: on.has('cpu.temp') || on.has('gpu.temp'),
  };
}

/** Un identifiant inconnu (ex. « automation », règles sur métriques quelconques) demande tout : sûr par défaut. */
export function needsFor(ids: Iterable<string>, rules: AlertRule[]): Needs {
  let n = NO_NEEDS;
  let any = false;
  for (const id of ids) {
    any = true;
    n = mergeNeeds(n, VIEW_NEEDS[id] ?? ALL_NEEDS);
  }
  return any ? mergeNeeds(n, alertNeeds(rules)) : NO_NEEDS;
}

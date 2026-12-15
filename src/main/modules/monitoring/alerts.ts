import type { AlertEvent, AlertRule, MetricsSample } from '../../../shared/types';

export const DEFAULT_RULES: AlertRule[] = [
  { id: 'cpu-load', metric: 'cpu.load', threshold: 90, enabled: true },
  { id: 'cpu-temp', metric: 'cpu.temp', threshold: 85, enabled: true },
  { id: 'mem-used', metric: 'mem.usedPct', threshold: 90, enabled: true },
  { id: 'gpu-temp', metric: 'gpu.temp', threshold: 85, enabled: true },
  { id: 'gpu-load', metric: 'gpu.load', threshold: 98, enabled: false },
  { id: 'disk-use', metric: 'disk.usePct', threshold: 90, enabled: true },
];

/** Valeur mesurée pour une métrique, ou null si le capteur est indisponible (aucune alerte dans ce cas). */
export function metricValue(s: MetricsSample, metric: AlertRule['metric']): number | null {
  switch (metric) {
    case 'cpu.load':
      return s.cpu.load;
    case 'cpu.temp':
      return s.cpu.tempC.ok ? s.cpu.tempC.value : null;
    case 'mem.usedPct':
      return s.mem.totalB > 0 ? (s.mem.usedB / s.mem.totalB) * 100 : null;
    case 'gpu.temp':
      return s.gpu.ok ? s.gpu.value.tempC : null;
    case 'gpu.load':
      return s.gpu.ok ? s.gpu.value.load : null;
    case 'disk.usePct':
      return s.disks.length ? Math.max(...s.disks.map((d) => d.usePct)) : null;
  }
}

/** Évalue les règles. `lastFired` impose un délai entre deux alertes identiques. */
export function evaluateAlerts(
  s: MetricsSample,
  rules: AlertRule[],
  lastFired: Map<string, number>,
  cooldownMs = 5 * 60_000,
): AlertEvent[] {
  const out: AlertEvent[] = [];
  for (const r of rules) {
    if (!r.enabled) continue;
    const v = metricValue(s, r.metric);
    if (v === null || v < r.threshold) continue;
    const last = lastFired.get(r.id) ?? 0;
    if (s.t - last < cooldownMs) continue;
    lastFired.set(r.id, s.t);
    out.push({ at: s.t, ruleId: r.id, metric: r.metric, value: Math.round(v * 10) / 10, threshold: r.threshold });
  }
  return out;
}

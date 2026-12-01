import type { AutoAction, AutoRule, MetricsSample } from '../../../shared/types';
import { metricValue } from '../monitoring/alerts';


export const PROTECTED_PROCESSES = [
  'system', 'registry', 'smss.exe', 'csrss.exe', 'wininit.exe', 'winlogon.exe', 'services.exe', 'lsass.exe', 'svchost.exe', 'dwm.exe', 'explorer.exe',
  'msmpeng.exe', 'nissrv.exe', 'securityhealthservice.exe', 'securityhealthsystray.exe', 'mssense.exe', 'sihost.exe', 'fontdrvhost.exe',
  'auradontcap.exe', 'electron.exe',
];
export const isProtectedProcess = (name: string): boolean => PROTECTED_PROCESSES.includes(name.trim().toLowerCase());


export function effectiveCooldownMs(rule: AutoRule): number {
  const kills = rule.actions.some((a: AutoAction) => a.type === 'kill-process');
  const floor = kills ? 300 : rule.trigger.type === 'metric' ? 60 : 0;
  return Math.max(rule.cooldownSec, floor) * 1000;
}

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

export class Engine {
  private since = new Map<string, number>();
  private last = new Map<string, number>();
  private daily = new Map<string, string>();

  constructor(private startedAt: number) {}

  /** Mémorise une exécution (aussi lors d'un test manuel) pour appliquer le délai. */
  markRun(id: string, at: number): void {
    this.last.set(id, at);
  }

  private cooled(rule: AutoRule, at: number): boolean {
    const last = this.last.get(rule.id) ?? rule.lastRun;
    // Jamais exécutée : aucun délai à respecter.
    return last === null || last === undefined || at - last >= effectiveCooldownMs(rule);
  }

  onSample(rules: AutoRule[], s: MetricsSample): AutoRule[] {
    const out: AutoRule[] = [];
    for (const r of rules) {
      if (!r.enabled || r.trigger.type !== 'metric') continue;
      const v = metricValue(s, r.trigger.metric);
      if (v === null || v < r.trigger.threshold) {
        this.since.delete(r.id);
        continue;
      }
      const from = this.since.get(r.id) ?? s.t;
      this.since.set(r.id, from);
      if (s.t - from >= r.trigger.forSec * 1000 && this.cooled(r, s.t)) {
        this.markRun(r.id, s.t);
        this.since.delete(r.id);
        out.push(r);
      }
    }
    return out;
  }

  onTick(rules: AutoRule[], now: Date): AutoRule[] {
    const t = now.getTime();
    const out: AutoRule[] = [];
    for (const r of rules) {
      if (!r.enabled) continue;
      const tr = r.trigger;
      if (tr.type === 'daily') {
        const [h, m] = tr.time.split(':').map(Number);
        const sched = new Date(now);
        sched.setHours(h ?? 0, m ?? 0, 0, 0);
        const late = t - sched.getTime();
        // Exécutée dans les 10 minutes après l'heure prévue, une seule fois par jour ; jamais « en rattrapage » plus tard.
        if (tr.days.includes(now.getDay()) && late >= 0 && late < 10 * 60_000 && this.daily.get(r.id) !== dayKey(now)) {
          this.daily.set(r.id, dayKey(now));
          this.markRun(r.id, t);
          out.push(r);
        }
      } else if (tr.type === 'interval') {
        const base = this.last.get(r.id) ?? r.lastRun ?? this.startedAt;
        if (t - base >= tr.everyMin * 60_000) {
          this.markRun(r.id, t);
          out.push(r);
        }
      }
    }
    return out;
  }

  onStartup(rules: AutoRule[], at: number): AutoRule[] {
    const out = rules.filter((r) => r.enabled && r.trigger.type === 'startup');
    for (const r of out) this.markRun(r.id, at);
    return out;
  }
}

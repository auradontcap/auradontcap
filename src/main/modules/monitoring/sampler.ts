import type { MetricsSample } from '../../../shared/types';

/**
 * Échantillonneur à abonnement : aucune mesure n'est faite tant qu'aucune page
 * (Tableau de bord, Monitoring) ne l'a demandée. Le logiciel reste léger au repos.
 */
export class Sampler {
  private timer: NodeJS.Timeout | null = null;
  private subs = new Set<string>();
  private history: MetricsSample[] = [];
  private busy = false;

  constructor(
    private collect: () => Promise<MetricsSample>,
    private onSample: (s: MetricsSample) => void,
    private intervalMs = 2000,
    private maxHistory = 900,
    /** Appelé quand l'échantillonnage démarre (true) ou s'arrête (false) : sert à ne lancer les sondes que si nécessaire. */
    private onState?: (active: boolean) => void,
  ) {}
  private wasActive = false;
  private notify(): void {
    const a = this.timer !== null;
    if (a !== this.wasActive) {
      this.wasActive = a;
      this.onState?.(a);
    }
  }

  /** Rythme courant en ms ; 0 = en pause (fenêtre réduite, jeu en cours…). */
  private pace = 0;
  private paceInit = false;

  subscribe(id: string): void {
    this.subs.add(id);
    if (!this.paceInit) {
      this.pace = this.intervalMs;
      this.paceInit = true;
    }
    this.schedule(true);
  }

  /** Change le rythme sans arrêter les abonnés : 0 met en pause, sans perdre l'historique. */
  setPace(ms: number): void {
    this.pace = ms;
    this.paceInit = true;
    if (this.subs.size > 0) this.schedule(ms > 0);
    else if (this.timer) this.clear();
  }

  private clear(quiet = false): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (!quiet) this.notify();
  }

  private schedule(immediate: boolean): void {
    this.clear(true);
    if (this.subs.size === 0 || this.pace <= 0) return this.notify();
    this.timer = setInterval(() => void this.tick(), this.pace);
    this.notify(); // les sondes démarrent avant la première mesure
    if (immediate) void this.tick();
  }

  unsubscribe(id: string): void {
    this.subs.delete(id);
    if (this.subs.size === 0) this.clear();
  }

  private async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const s = await this.collect();
      this.history.push(s);
      if (this.history.length > this.maxHistory) this.history.shift();
      this.onSample(s);
    } catch {
      /* une mesure ratée est simplement ignorée */
    } finally {
      this.busy = false;
    }
  }

  /** Identifiants des pages abonnées (sert à déduire les sondes utiles). */
  ids(): string[] {
    return [...this.subs];
  }

  last(): MetricsSample | null {
    return this.history[this.history.length - 1] ?? null;
  }

  getHistory(): MetricsSample[] {
    return this.history;
  }

  get active(): boolean {
    return this.timer !== null;
  }

  get currentPace(): number {
    return this.pace;
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.subs.clear();
    this.notify();
  }
}

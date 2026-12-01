import type { MetricsSample } from '../../../shared/types';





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
    this.notify(); 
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
      
    } finally {
      this.busy = false;
    }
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

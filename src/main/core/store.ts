import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';






const pending = new Set<JsonStore<object>>();

export class JsonStore<T extends object> {
  private data: T;
  private timer: NodeJS.Timeout | null = null;
  
  static debounceMs = 250;

  constructor(private file: string, private defaults: T) {
    this.data = this.read();
  }

  private parse(file: string): T | null {
    try {
      if (!existsSync(file)) return null;
      return { ...structuredClone(this.defaults), ...(JSON.parse(readFileSync(file, 'utf8')) as Partial<T>) };
    } catch {
      return null;
    }
  }

  private read(): T {
    const main = this.parse(this.file);
    if (main) return main;
    if (existsSync(this.file)) {
      
      try {
        renameSync(this.file, `${this.file}.corrompu-${Date.now()}`);
      } catch {
        /* ignore */
      }
    }
    return this.parse(this.file + '.bak') ?? structuredClone(this.defaults);
  }

  get(): T {
    return this.data;
  }

  update(mutator: (draft: T) => void): T {
    mutator(this.data);
    if (JsonStore.debounceMs <= 0) this.flush();
    else if (!this.timer) {
      pending.add(this as unknown as JsonStore<object>);
      this.timer = setTimeout(() => this.flush(), JsonStore.debounceMs);
      this.timer.unref?.();
    }
    return this.data;
  }

  /** Écrit tout de suite (et annule l'écriture différée). */
  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    pending.delete(this as unknown as JsonStore<object>);
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    // Dernière version saine conservée avant d'être remplacée.
    if (existsSync(this.file)) {
      try {
        copyFileSync(this.file, this.file + '.bak');
      } catch {
        /* copie impossible : sans gravité */
      }
    }
    renameSync(tmp, this.file);
  }

  static flushAll(): void {
    for (const s of [...pending]) {
      try {
        s.flush();
      } catch {
        /* disque indisponible : rien de plus à faire à la fermeture */
      }
    }
  }
}

import { appendFileSync, mkdirSync, readFileSync, existsSync, statSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'audit';

export interface LogEntry {
  at: number;
  level: LogLevel;
  scope: string;
  message: string;
}






export class Logger {
  private ring: LogEntry[] = [];
  private file: string | null = null;
  private size = 0;
  
  static maxBytes = 5 * 1024 * 1024;

  constructor(dir?: string) {
    if (dir) {
      mkdirSync(dir, { recursive: true });
      this.file = join(dir, 'auradontcap.log.jsonl');
      this.loadTail();
      try { this.size = existsSync(this.file) ? statSync(this.file).size : 0; } catch { this.size = 0; }
    }
  }

  private loadTail(): void {
    if (!this.file || !existsSync(this.file)) return;
    try {
      const lines = readFileSync(this.file, 'utf8').trim().split('\n').slice(-500);
      for (const l of lines) {
        try {
          this.ring.push(JSON.parse(l) as LogEntry);
        } catch {
          
        }
      }
    } catch {
      
    }
  }

  static redact(text: string): string {
    return text
      .replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***')
      .replace(/AIza[0-9A-Za-z_-]{20,}/g, 'AIza***')
      .replace(/(Bearer\s+)[A-Za-z0-9._-]{8,}/gi, '$1***')
      .replace(/(api[_-]?key["':= ]+)[A-Za-z0-9._-]{8,}/gi, '$1***');
  }

  log(level: LogLevel, scope: string, message: string): void {
    const entry: LogEntry = { at: Date.now(), level, scope, message: Logger.redact(message) };
    this.ring.push(entry);
    if (this.ring.length > 2000) this.ring.splice(0, this.ring.length - 2000);
    if (this.file) {
      try {
        const line = JSON.stringify(entry) + '\n';
        if (this.size + line.length > Logger.maxBytes) {
          try { rmSync(this.file + '.1', { force: true }); renameSync(this.file, this.file + '.1'); } catch {  }
          this.size = 0;
        }
        appendFileSync(this.file, line);
        this.size += line.length;
      } catch {
        
      }
    }
  }

  info = (scope: string, m: string) => this.log('info', scope, m);
  warn = (scope: string, m: string) => this.log('warn', scope, m);
  error = (scope: string, m: string) => this.log('error', scope, m);
  audit = (scope: string, m: string) => this.log('audit', scope, m);

  recent(limit = 200, level?: LogLevel): LogEntry[] {
    const list = level ? this.ring.filter((e) => e.level === level) : this.ring;
    return list.slice(-limit);
  }
}

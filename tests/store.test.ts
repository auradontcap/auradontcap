import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Logger } from '../src/main/core/logger';
import { JsonStore } from '../src/main/core/store';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'aura-store-')); });
afterEach(() => { JsonStore.debounceMs = 0; Logger.maxBytes = 5 * 1024 * 1024; });

describe('JsonStore', () => {
  it('regroupe les écritures et vide tout avec flushAll', () => {
    JsonStore.debounceMs = 10_000;
    const f = join(dir, 'a.json');
    const s = new JsonStore(f, { n: 0 });
    for (let i = 1; i <= 50; i++) s.update((d) => { d.n = i; });
    expect(existsSync(f)).toBe(false);
    JsonStore.flushAll();
    expect(JSON.parse(readFileSync(f, 'utf8')).n).toBe(50);
  });
  it('reprend la dernière version saine si le fichier est corrompu, sans jamais le détruire', () => {
    JsonStore.debounceMs = 0;
    const f = join(dir, 'b.json');
    const s = new JsonStore(f, { n: 0 });
    s.update((d) => { d.n = 1; });
    s.update((d) => { d.n = 2; });
    writeFileSync(f, '{ corrompu');
    const r = new JsonStore(f, { n: 0 });
    expect(r.get().n).toBe(1);
    expect(readdirSync(dir).some((x) => x.startsWith('b.json.corrompu-'))).toBe(true);
  });
});

describe('Logger', () => {
  it('fait tourner le fichier au lieu de grossir sans limite', () => {
    Logger.maxBytes = 2000;
    const l = new Logger(join(dir, 'logs'));
    for (let i = 0; i < 100; i++) l.info('t', `ligne ${i} ${'x'.repeat(40)}`);
    const files = readdirSync(join(dir, 'logs'));
    expect(files).toContain('auradontcap.log.jsonl.1');
    expect(readFileSync(join(dir, 'logs', 'auradontcap.log.jsonl'), 'utf8').length).toBeLessThanOrEqual(2100);
  });
});

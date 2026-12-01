import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Logger } from '../src/main/core/logger';
import { Registry } from '../src/main/core/registry';
import { Vault, type Cipher } from '../src/main/core/vault';
import { isAllowedProviderUrl } from '../src/main/modules/ai/url';

const tmp = () => mkdtempSync(join(tmpdir(), 'aura-'));
const fakeCipher = (available = true): Cipher => ({
  available: () => available,
  encrypt: (s) => Buffer.from('enc:' + s).toString('base64'),
  decrypt: (b) => Buffer.from(b, 'base64').toString().replace(/^enc:/, ''),
});

describe('Logger', () => {
  it('masque les clés API', () => {
    expect(Logger.redact('clé sk-abcdefghij1234 ok')).not.toContain('abcdefghij');
    expect(Logger.redact('Authorization: Bearer abc.def-123456789')).toContain('Bearer ***');
    expect(Logger.redact('AIzaSyA1234567890abcdefghijkl')).toBe('AIza***');
  });
  it('écrit et relit le journal', () => {
    const dir = tmp();
    new Logger(dir).audit('t', 'action sensible');
    const again = new Logger(dir);
    expect(again.recent().some((e) => e.level === 'audit' && e.message === 'action sensible')).toBe(true);
    expect(readFileSync(join(dir, 'auradontcap.log.jsonl'), 'utf8')).toContain('action sensible');
  });
});

describe('Vault', () => {
  it('chiffre sur disque et relit la valeur', () => {
    const f = join(tmp(), 'v.json');
    const v = new Vault(f, fakeCipher());
    v.set('a', 'secret-value');
    expect(readFileSync(f, 'utf8')).not.toContain('secret-value');
    expect(new Vault(f, fakeCipher()).get('a')).toBe('secret-value');
  });
  it('refuse d’écrire en clair si le chiffrement est indisponible', () => {
    const v = new Vault(join(tmp(), 'v.json'), fakeCipher(false));
    expect(() => v.set('a', 'x')).toThrow();
    expect(v.has('a')).toBe(false);
  });
  it('supprime un secret', () => {
    const v = new Vault(join(tmp(), 'v.json'), fakeCipher());
    v.set('a', 'xxxx');
    v.delete('a');
    expect(v.get('a')).toBeNull();
  });
});

describe('Registry', () => {
  const make = () =>
    new Registry({ logger: new Logger(), confirm: async () => true, emit: () => undefined, paths: { data: tmp() } });
  it('valide les entrées avec zod', async () => {
    const r = make();
    r.handle('app:modules', z.object({ n: z.number() }), ({ n }) => n * 2);
    expect(await r.invoke('app:modules', { n: 2 })).toEqual({ ok: true, data: 4 });
    const bad = await r.invoke('app:modules', { n: 'x' });
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain('invalides');
  });
  it('refuse un canal inconnu et un doublon', async () => {
    const r = make();
    expect((await r.invoke('nope', {})).ok).toBe(false);
    r.handle('app:logs', null, () => 1);
    expect(() => r.handle('app:logs', null, () => 2)).toThrow();
  });
  it('transforme une exception en erreur', async () => {
    const r = make();
    r.handle('app:logs', null, () => {
      throw new Error('boom');
    });
    expect(await r.invoke('app:logs', undefined)).toEqual({ ok: false, error: 'boom' });
  });
});

describe('isAllowedProviderUrl', () => {
  it.each([
    ['https://api.openai.com/v1', true],
    ['http://127.0.0.1:11434/v1', true],
    ['http://localhost:1234/v1', true],
    ['http://192.168.1.20:8000/v1', true],
    ['http://172.20.0.5/v1', true],
    ['http://api.example.com/v1', false],
    ['http://8.8.8.8/v1', false],
    ['http://172.40.0.5/v1', false],
    ['ftp://x.y/z', false],
    ['pas une url', false],
    ['javascript:alert(1)', false],
  ])('%s → %s', (u, expected) => expect(isAllowedProviderUrl(u)).toBe(expected));
});

import { pickDefaultModel } from '../src/main/modules/ai/presets';
describe('modèle par défaut conseillé', () => {
  it('Groq : Llama 3.3 70B si présent, jamais un modèle audio', () => {
    expect(pickDefaultModel('groq', ['whisper-large-v3', 'llama-3.1-8b-instant', 'llama-3.3-70b-versatile'])).toBe('llama-3.3-70b-versatile');
    expect(pickDefaultModel('groq', ['whisper-large-v3', 'playai-tts', 'llama-3.1-8b-instant'])).toBe('llama-3.1-8b-instant');
    expect(pickDefaultModel('groq', ['whisper-large-v3'])).toBeNull();
  });
  it('autres fournisseurs et repli sur le premier modèle de discussion', () => {
    expect(pickDefaultModel('mistral', ['mistral-embed', 'mistral-small-latest'])).toBe('mistral-small-latest');
    expect(pickDefaultModel('openrouter', ['a/b', 'meta-llama/llama-3.3-70b-instruct:free'])).toBe('meta-llama/llama-3.3-70b-instruct:free');
    expect(pickDefaultModel('inconnu', ['text-embedding-3', 'gpt-x'])).toBe('gpt-x');
  });
});

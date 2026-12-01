import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChatEvent, DataSentRecord } from '../src/shared/types';
import { Logger } from '../src/main/core/logger';
import { Registry } from '../src/main/core/registry';
import { Vault } from '../src/main/core/vault';
import { registerAiModule } from '../src/main/modules/ai';

let server: Server;
let base: string;
const hits: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      if (req.url?.endsWith('/models')) return void res.end(JSON.stringify({ data: [{ id: 'gros-modele-3' }, { id: 'petit-modele-2' }] }));
      const model = (JSON.parse(b) as { model: string }).model;
      hits.push(model);
      if (model === 'gros-modele-3') return void (res.writeHead(503, { 'content-type': 'application/json' }), res.end('{"error":{"message":"high demand"}}'));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: `réponse de ${model}` } }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(() => void server.close());

const setup = async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aura-fb-'));
  const events: ChatEvent[] = [];
  const reg = new Registry({ logger: new Logger(join(dir, 'logs')), paths: { data: dir }, emit: (_c, p) => void events.push(p as ChatEvent), confirm: async () => true });
  registerAiModule(reg, { vault: new Vault(join(dir, 'v.json'), { available: () => true, encrypt: (s) => s, decrypt: (s) => s }), getSystemContext: async () => '', retryBaseMs: 5 });
  const call = async <T>(ch: string, p?: unknown) => ((await reg.invoke(ch, p)) as { ok: boolean; data: T }).data;
  const pr = await call<{ id: string }>('ai:providers:save', { label: 'Cloud', protocol: 'openai', baseUrl: base, enabled: true, local: false, defaultModel: null, params: { temperature: 0.5, maxTokens: 100 } });
  return { reg, events, call, providerId: pr.id };
};
const finished = async (events: ChatEvent[], id: string) => {
  for (let i = 0; i < 300 && !events.some((e) => e.streamId === id && (e.type === 'done' || e.type === 'error')); i++) await new Promise((r) => setTimeout(r, 20));
};
const start = (s: Awaited<ReturnType<typeof setup>>, streamId: string, fallback: boolean) =>
  s.call('ai:chat:start', { streamId, task: 'conversation', messages: [{ role: 'user', content: 'salut' }], includeSystemContext: false, fallback, target: { providerId: s.providerId, modelId: 'gros-modele-3' } });

describe('repli automatique quand un modèle est surchargé', () => {
  it('bascule sur un autre modèle du même fournisseur, le dit et le journalise', async () => {
    const s = await setup();
    hits.length = 0;
    await start(s, 'a', true);
    await finished(s.events, 'a');
    const mine = s.events.filter((e) => e.streamId === 'a');
    expect(mine.some((e) => e.type === 'notice' && /petit-modele-2/.test(e.meta ?? ''))).toBe(true);
    expect(mine.filter((e) => e.type === 'chunk').map((e) => e.text).join('')).toBe('réponse de petit-modele-2');
    expect(mine.at(-1)?.type).toBe('done');
    expect(hits.filter((m) => m === 'gros-modele-3')).toHaveLength(4); // 4 tentatives avant de basculer
    const sent = await s.call<DataSentRecord[]>('ai:datasent:list');
    expect(sent.some((d) => d.model === 'petit-modele-2' && d.categories.includes('repli automatique'))).toBe(true);
  });
  it('sans l’option : erreur claire avec conseil, aucun autre modèle utilisé', async () => {
    const s = await setup();
    hits.length = 0;
    await start(s, 'b', false);
    await finished(s.events, 'b');
    const last = s.events.filter((e) => e.streamId === 'b').at(-1)!;
    expect(last.type).toBe('error');
    expect(last.error).toMatch(/HTTP 503/);
    expect(last.error).toMatch(/surchargé/);
    expect(hits.every((m) => m === 'gros-modele-3')).toBe(true);
  });
});

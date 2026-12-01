import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProviderConfig } from '../src/shared/types';
import { chatStream, listModels } from '../src/main/modules/ai/client';
import { collectSample, summarizeForAi } from '../src/main/modules/monitoring/collector';


let server: Server;
let base: string;
const counts: Record<string, number> = {};
const seen: { url: string; headers: Record<string, string | string[] | undefined>; body: string }[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push({ url: req.url ?? '', headers: req.headers, body });
      const sse = (lines: string[]) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(lines.map((l) => `data: ${l}\n\n`).join(''));
      };
      if (req.url === '/openai/models') return void res.end(JSON.stringify({ data: [{ id: 'gpt-x' }, { id: 'gpt-y' }] }));
      if (req.url === '/gemini/models?pageSize=200')
        return void res.end(JSON.stringify({ models: [{ name: 'models/gem-1', displayName: 'Gem 1', supportedGenerationMethods: ['generateContent'] }, { name: 'models/emb', supportedGenerationMethods: ['embedContent'] }] }));
      if (req.url === '/openai/chat/completions')
        return sse([JSON.stringify({ choices: [{ delta: { content: 'Bon' } }] }), JSON.stringify({ choices: [{ delta: { content: 'jour' } }] }), JSON.stringify({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 2 } }), '[DONE]']);
      if (req.url === '/anthropic/messages')
        return sse([
          JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 7 } } }),
          JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Sal' } }),
          JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'ut' } }),
          JSON.stringify({ type: 'message_delta', usage: { output_tokens: 3 } }),
        ]);
      if (req.url?.startsWith('/gemini/models/gem-1:streamGenerateContent'))
        return sse([JSON.stringify({ candidates: [{ content: { parts: [{ text: 'He' }] } }] }), JSON.stringify({ candidates: [{ content: { parts: [{ text: 'llo' }] } }], usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2 } })]);
      if (req.url?.startsWith('/gemini/models/flaky:')) {
        counts.flaky = (counts.flaky ?? 0) + 1;
        if (counts.flaky < 3) return void (res.writeHead(503, { 'content-type': 'application/json' }), res.end('{"error":{"code":503,"message":"high demand","status":"UNAVAILABLE"}}'));
        return sse([JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Enfin !' }] } }] })]);
      }
      if (req.url?.startsWith('/gemini/models/down:')) {
        counts.down = (counts.down ?? 0) + 1;
        return void (res.writeHead(503, { 'content-type': 'application/json' }), res.end('{"error":{"code":503,"message":"high demand"}}'));
      }
      if (req.url?.startsWith('/gemini/models/badreq:')) {
        counts.badreq = (counts.badreq ?? 0) + 1;
        return void (res.writeHead(400, { 'content-type': 'application/json' }), res.end('{"error":{"message":"bad"}}'));
      }
      // Cas réels de fournisseurs : silence, réponse vide épuisée par la réflexion, blocage, erreur dans le flux, pensées internes.
      if (req.url?.startsWith('/gemini/models/silent:')) return void res.writeHead(200, { 'content-type': 'text/event-stream' }); // ne finit jamais
      if (req.url?.startsWith('/gemini/models/thinking:'))
        return sse([JSON.stringify({ candidates: [{ content: { role: 'model' }, finishReason: 'MAX_TOKENS' }], usageMetadata: { thoughtsTokenCount: 8000 } })]);
      if (req.url?.startsWith('/gemini/models/blocked:')) return sse([JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } })]);
      if (req.url?.startsWith('/gemini/models/inerror:')) return sse([JSON.stringify({ error: { code: 429, message: 'Quota dépassé' } })]);
      if (req.url?.startsWith('/gemini/models/thoughts:'))
        return sse([JSON.stringify({ candidates: [{ content: { parts: [{ text: 'je réfléchis', thought: true }, { text: 'Bonjour !' }] } }] })]);
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end('{"error":"nope"}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => void server.close());

const prov = (protocol: ProviderConfig['protocol'], path: string): ProviderConfig => ({
  id: path, label: path, protocol, baseUrl: `${base}/${path}`, enabled: true, local: true, keys: [], activeKeyId: null, defaultModel: null,
  params: { temperature: 0.5, maxTokens: 100 }, lastError: null,
});
const run = async (p: ProviderConfig, model: string, key = 'k-123') => {
  let text = '';
  const usage = await chatStream({ provider: p, apiKey: key, model, signal: new AbortController().signal, messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'salut' }], onChunk: (t) => (text += t) });
  return { text, usage };
};

describe('clients IA (serveur simulé)', () => {
  it('OpenAI-compatible : modèles, streaming, usage, en-tête Bearer', async () => {
    const p = prov('openai', 'openai');
    expect((await listModels(p, 'k-123')).map((m) => m.id)).toEqual(['gpt-x', 'gpt-y']);
    const r = await run(p, 'gpt-x');
    expect(r.text).toBe('Bonjour');
    expect(r.usage).toEqual({ inputTokens: 5, outputTokens: 2 });
    expect(seen.find((s) => s.url === '/openai/models')?.headers['authorization']).toBe('Bearer k-123');
    expect(JSON.parse(seen.find((s) => s.url === '/openai/chat/completions')!.body)).toMatchObject({ model: 'gpt-x', stream: true, max_tokens: 100 });
  });
  it('Anthropic : system séparé, en-têtes x-api-key, streaming', async () => {
    const r = await run(prov('anthropic', 'anthropic'), 'claude-x');
    expect(r.text).toBe('Salut');
    expect(r.usage).toEqual({ inputTokens: 7, outputTokens: 3 });
    const req = seen.find((s) => s.url === '/anthropic/messages')!;
    expect(req.headers['x-api-key']).toBe('k-123');
    expect(req.headers['anthropic-version']).toBeDefined();
    const b = JSON.parse(req.body);
    expect(b.system).toBe('sys');
    expect(b.messages).toEqual([{ role: 'user', content: 'salut' }]);
  });
  it('Gemini : filtre les modèles génératifs, clé en en-tête (pas dans l’URL), streaming', async () => {
    const p = prov('gemini', 'gemini');
    expect((await listModels(p, 'k-123')).map((m) => m.id)).toEqual(['gem-1']);
    const r = await run(p, 'gem-1');
    expect(r.text).toBe('Hello');
    const req = seen.find((s) => s.url?.startsWith('/gemini/models/gem-1:stream'))!;
    expect(req.headers['x-goog-api-key']).toBe('k-123');
    expect(req.url).not.toContain('k-123');
    expect(JSON.parse(req.body).systemInstruction.parts[0].text).toBe('sys');
  });
  it('remonte une erreur HTTP lisible', async () => {
    await expect(run(prov('openai', 'inconnu'), 'x')).rejects.toThrow(/HTTP 401/);
  });
  it('interrompt le flux sur abort', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(chatStream({ provider: prov('openai', 'openai'), apiKey: null, model: 'x', messages: [{ role: 'user', content: 'a' }], signal: ac.signal, onChunk: () => undefined })).rejects.toThrow();
  });
});

describe('robustesse des flux (cas réels Gemini)', () => {
  const g = () => prov('gemini', 'gemini');
  it('abandonne avec un message clair si le fournisseur reste muet', async () => {
    await expect(chatStream({ provider: g(), apiKey: 'k', model: 'silent', signal: new AbortController().signal, messages: [{ role: 'user', content: 'a' }], onChunk: () => undefined, idleMs: 300 })).rejects.toThrow(/n’a pas répondu|n’a rien envoyé/);
  });
  it('explique une réponse vide due à la réflexion (MAX_TOKENS)', async () => {
    await expect(run(g(), 'thinking')).rejects.toThrow(/Réponse vide.*réflexion.*jetons/);
  });
  it('explique un blocage de la demande', async () => {
    await expect(run(g(), 'blocked')).rejects.toThrow(/bloquée par Google : SAFETY/);
  });
  it('remonte une erreur envoyée dans le flux', async () => {
    await expect(run(g(), 'inerror')).rejects.toThrow(/429.*Quota dépassé/);
  });
  it('ignore les pensées internes et ne garde que la réponse', async () => {
    expect((await run(g(), 'thoughts')).text).toBe('Bonjour !');
  });
  it('n’envoie pas de message vide et laisse de la marge à la réflexion', async () => {
    let text = '';
    await chatStream({ provider: g(), apiKey: 'k', model: 'gem-1', signal: new AbortController().signal, messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: '' }, { role: 'user', content: 'b' }], onChunk: (t) => (text += t) });
    const req = seen.filter((x) => x.url?.startsWith('/gemini/models/gem-1:stream')).pop()!;
    const body = JSON.parse(req.body);
    expect(body.contents).toHaveLength(2);
    expect(body.generationConfig.maxOutputTokens).toBeGreaterThanOrEqual(8192);
    expect(text).toBe('Hello');
  });
});

describe('surcharge du fournisseur (HTTP 503)', () => {
  const go = (model: string, onRetry?: (i: { attempt: number }) => void) => {
    let text = '';
    return chatStream({ provider: prov('gemini', 'gemini'), apiKey: 'k', model, signal: new AbortController().signal, messages: [{ role: 'user', content: 'a' }], onChunk: (t) => (text += t), retryBaseMs: 5, onRetry }).then(() => text);
  };
  it('réessaie automatiquement puis réussit', async () => {
    const tries: number[] = [];
    expect(await go('flaky', (i) => tries.push(i.attempt))).toBe('Enfin !');
    expect(tries).toEqual([2, 3]);
    expect(counts.flaky).toBe(3);
  });
  it('abandonne après 4 tentatives avec l’erreur du fournisseur', async () => {
    await expect(go('down')).rejects.toThrow(/HTTP 503/);
    expect(counts.down).toBe(4);
  });
  it('ne rejoue pas une erreur de requête (400)', async () => {
    await expect(go('badreq')).rejects.toThrow(/HTTP 400/);
    expect(counts.badreq).toBe(1);
  });
  it('s’arrête tout de suite si l’utilisateur annule pendant l’attente', async () => {
    const ac = new AbortController();
    const p = chatStream({ provider: prov('gemini', 'gemini'), apiKey: 'k', model: 'down', signal: ac.signal, messages: [{ role: 'user', content: 'a' }], onChunk: () => undefined, retryBaseMs: 5000, onRetry: () => ac.abort() });
    await expect(p).rejects.toThrow();
  });
});

describe('collecte système réelle (smoke test)', () => {
  it('renvoie des mesures cohérentes et signale les capteurs absents', async () => {
    const s = await collectSample();
    expect(s.mem.totalB).toBeGreaterThan(0);
    expect(s.mem.usedB).toBeLessThanOrEqual(s.mem.totalB);
    expect(s.cpu.load).toBeGreaterThanOrEqual(0);
    expect(s.cpu.load).toBeLessThanOrEqual(100);
    for (const r of [s.cpu.tempC, s.cpu.powerW, s.gpu, s.diskIO, s.net]) {
      expect(typeof r.ok).toBe('boolean');
      if (!r.ok) expect(r.reason.length).toBeGreaterThan(5);
    }
    expect(summarizeForAi(s)).toContain('RAM');
  }, 30000);
});

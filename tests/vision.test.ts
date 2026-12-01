import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CATALOG, classifyAiError, resolveCaps, visionRank } from '../src/shared/capabilities';
import { findUiElement, parseDeskScript } from '../src/shared/deskScript';
import { Logger } from '../src/main/core/logger';
import { Registry } from '../src/main/core/registry';
import { Vault } from '../src/main/core/vault';
import { registerAiModule } from '../src/main/modules/ai';
import { stripThink } from '../src/main/modules/ai/client';
import { answerMatches, solidPng, TEST_COLORS } from '../src/main/modules/ai/testimage';
import { registerAgentModule } from '../src/main/modules/agent';
import type { DeskAction } from '../src/main/modules/agent/desktop';


let server: Server;
let base: string;
const seen: { auth: string; model: string; hasImage: boolean; hasTools: boolean; system: string; user: string }[] = [];
const MODELS: Record<string, string[]> = { good: ['qwen/qwen3.8-27b', 'llama-3.1-8b-instant'], textonly: ['llama-3.1-8b-instant'] };
let scripted: string[] = [];

function colorOfPng(dataUrl: string): string {
  const buf = Buffer.from(dataUrl.split(',')[1]!, 'base64');
  let off = 8;
  const idat: Buffer[] = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    if (type === 'IDAT') idat.push(buf.subarray(off + 8, off + 8 + len));
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const [r, g, b] = [raw[1]!, raw[2]!, raw[3]!];
  const best = TEST_COLORS.map((c) => ({ c, d: Math.abs(c.rgb[0] - r) + Math.abs(c.rgb[1] - g) + Math.abs(c.rgb[2] - b) })).sort((a, b2) => a.d - b2.d)[0]!;
  return best.c.fr;
}

beforeAll(async () => {
  server = createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      const auth = String(req.headers.authorization ?? '').replace('Bearer ', '');
      const json = (code: number, o: unknown) => (res.writeHead(code, { 'content-type': 'application/json' }), res.end(JSON.stringify(o)));
      if (auth !== 'good' && auth !== 'textonly') return json(401, { error: { message: 'Invalid API Key' } });
      if (req.url?.endsWith('/models')) return json(200, { data: MODELS[auth]!.map((id) => ({ id })) });
      const body = JSON.parse(b) as { model: string; stream?: boolean; messages: { role: string; content: unknown }[]; tools?: unknown[] };
      const img = body.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).find((c: { type?: string }) => c.type === 'image_url') as { image_url: { url: string } } | undefined;
      const text = (m?: { content: unknown }) => (typeof m?.content === 'string' ? m.content : Array.isArray(m?.content) ? (m!.content as { text?: string }[]).map((x) => x.text ?? '').join('') : '');
      seen.push({ auth, model: body.model, hasImage: !!img, hasTools: !!body.tools, system: text(body.messages.find((m) => m.role === 'system')), user: text(body.messages.filter((m) => m.role === 'user').at(-1)) });
      if (!MODELS[auth]!.includes(body.model)) return json(404, { error: { message: `The model \`${body.model}\` does not exist`, code: 'model_not_found' } });
      if (body.model === 'limited') return json(429, { error: { message: 'Rate limit reached' } });
      if (img && body.model === 'llama-3.1-8b-instant') return json(400, { error: { message: 'messages[0].content must be a string: this model does not support image input' } });
      if (body.tools) return json(200, { choices: [{ message: { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'set_color', arguments: '{"color":"rouge"}' } }] } }] });
      let content: string;
      if (scripted.length) content = scripted.shift()!;
      else if (img) content = `<think>je regarde l'image {pas du json}</think>${colorOfPng(img.image_url.url)}`;
      else content = 'Bonjour !';
      if (body.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        return res.end(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`);
      }
      json(200, { choices: [{ message: { content }, finish_reason: 'stop' }] });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(() => void server.close());

const events: { type: string; text?: string }[] = [];
async function setup(key: 'good' | 'textonly' | 'wrong', baseUrl = base) {
  const dir = mkdtempSync(join(tmpdir(), 'aura-vis-'));
  const reg = new Registry({ logger: new Logger(join(dir, 'logs')), paths: { data: dir }, emit: (_c, p) => void events.push(p as { type: string; text?: string }), confirm: async () => true });
  const ai = registerAiModule(reg, { vault: new Vault(join(dir, 'v.json'), { available: () => true, encrypt: (s) => s, decrypt: (s) => s }), getSystemContext: async () => '', retryBaseMs: 5 });
  const call = async <T>(ch: string, p?: unknown) => {
    const r = (await reg.invoke(ch, p)) as { ok: boolean; data: T; error?: string };
    if (!r.ok) throw new Error(r.error);
    return r.data;
  };
  const pr = await call<{ id: string }>('ai:providers:save', { label: 'Groq', protocol: 'openai', baseUrl, enabled: true, local: false, defaultModel: null, params: { temperature: 0.2, maxTokens: 100 } });
  await call('ai:providers:addKey', { providerId: pr.id, label: 'k', secret: key });
  return { reg, ai, call, providerId: pr.id };
}

describe('capacités : pures', () => {
  it('Qwen 3.8 est reconnu comme multimodal sans être « testé », et un nom inconnu n’est jamais déclaré incapable', () => {
    const q = resolveCaps('qwen/qwen3.8-27b');
    expect(q.caps).toMatchObject({ imageIn: true, vision: true, tools: true, json: true, reasoning: true });
    expect(q.source.imageIn).toBe('catalog');
    const u = resolveCaps('mon-modele-maison-v7');
    expect(u.caps.imageIn).toBe(false);
    expect(u.source.imageIn).toBe('unknown');
    expect(visionRank(u)).toBe(0);
    expect(resolveCaps('whisper-large-v3').caps.textOut).toBe(false);
  });
  it('un réglage utilisateur ou un test réel l’emporte, dans cet ordre', () => {
    const decl = resolveCaps('mon-modele-maison-v7', { declared: { imageIn: true, vision: true } });
    expect(decl.source.imageIn).toBe('declared');
    expect(visionRank(decl)).toBe(3);
    const ko = resolveCaps('qwen/qwen3.8-27b', { tested: { at: 1, image: false, cause: 'no-image-support', detail: '' } });
    expect(ko.caps.imageIn).toBe(false);
    expect(visionRank(ko)).toBe(0);
    expect(visionRank(resolveCaps('qwen/qwen3.8-27b', { tested: { at: 1, image: true, cause: 'ok', detail: '' } }))).toBe(4);
    expect(CATALOG.length).toBeGreaterThan(3);
  });
  it('classe les vraies pannes', () => {
    expect(classifyAiError('fetch failed', false)).toBe('api-unreachable');
    expect(classifyAiError('HTTP 401 Unauthorized — Invalid API Key', false)).toBe('bad-key');
    expect(classifyAiError('HTTP 404 Not Found — model_not_found', false)).toBe('model-missing');
    expect(classifyAiError('HTTP 429 — Rate limit reached', true)).toBe('rate-limit');
    expect(classifyAiError('HTTP 503 Service Unavailable', true)).toBe('model-unavailable');
    expect(classifyAiError('HTTP 400 — this model does not support image input', true)).toBe('no-image-support');
    expect(classifyAiError('HTTP 400 — invalid image: could not decode base64', true)).toBe('image-rejected');
    expect(classifyAiError('quelque chose', false)).toBe('config');
  });
  it('génère un vrai PNG et juge les réponses sans confondre les couleurs', () => {
    const png = solidPng(8, 8, [220, 30, 30]);
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(answerMatches('Rouge.', TEST_COLORS[0]!)).toBe(true);
    expect(answerMatches('rouge ou bleu', TEST_COLORS[0]!)).toBe(false);
    expect(answerMatches('I see red', TEST_COLORS[0]!)).toBe(true);
    expect(stripThink('<think>a {b}</think> {"x":1}')).toBe('{"x":1}');
  });
});

describe('Test 1 — Groq + Qwen 3.8, message texte', () => {
  it('répond en texte', async () => {
    const s = await setup('good');
    events.length = 0;
    await s.call('ai:chat:start', { streamId: 't1', task: 'conversation', messages: [{ role: 'user', content: 'salut' }], includeSystemContext: false, target: { providerId: s.providerId, modelId: 'qwen/qwen3.8-27b' } });
    for (let i = 0; i < 100 && !events.some((e) => e.type === 'done'); i++) await new Promise((r) => setTimeout(r, 20));
    expect(events.filter((e) => e.type === 'chunk').map((e) => e.text).join('')).toBe('Bonjour !');
  });
});

describe('Test 2 & 3 — vraie image analysée, vrai appel d’outil', () => {
  it('Qwen est détecté, la vraie image est envoyée et décrite, les capacités sont mémorisées comme « testées »', async () => {
    const s = await setup('good');
    expect((await s.ai.visionStatus()).available).toBe(true);
    expect((await s.ai.visionTarget())?.model).toBe('qwen/qwen3.8-27b');
    seen.length = 0;
    const r = await s.call<{ ok: boolean; cause: string; steps: { id: string; ok: boolean }[] }>('ai:vision:test', { providerId: s.providerId, modelId: 'qwen/qwen3.8-27b' });
    expect(r.ok).toBe(true);
    expect(r.steps.map((x) => x.id)).toEqual(['key', 'api', 'model', 'image', 'tools']);
    expect(r.steps.every((x) => x.ok)).toBe(true);
    expect(seen.some((x) => x.hasImage && x.model === 'qwen/qwen3.8-27b')).toBe(true);
    expect(seen.some((x) => x.hasTools)).toBe(true);
    const row = (await s.call<{ modelId: string; source: Record<string, string>; caps: { tools: boolean } }[]>('ai:caps:list')).find((x) => x.modelId === 'qwen/qwen3.8-27b')!;
    expect(row.source.imageIn).toBe('tested');
    expect(row.caps.tools).toBe(true);
    const sent = await s.call<{ categories: string[] }[]>('ai:datasent:list');
    expect(JSON.stringify(sent)).toContain('test de vision');
  });
});

describe('Test 6 — pannes réelles distinguées', () => {
  it('modèle sans vision, modèle inexistant, clé fausse, API injoignable', async () => {
    const s = await setup('good');
    const t = (modelId: string) => s.call<{ ok: boolean; cause: string }>('ai:vision:test', { providerId: s.providerId, modelId });
    expect((await t('llama-3.1-8b-instant')).cause).toBe('no-image-support');
    expect((await t('modele-fantome')).cause).toBe('model-missing');
    const bad = await setup('wrong');
    expect((await bad.call<{ cause: string }>('ai:vision:test', { providerId: bad.providerId, modelId: 'qwen/qwen3.8-27b' })).cause).toBe('bad-key');
    const down = await setup('good', 'http://127.0.0.1:1/v1');
    expect((await down.call<{ cause: string }>('ai:vision:test', { providerId: down.providerId, modelId: 'qwen/qwen3.8-27b' })).cause).toBe('api-unreachable');
    
    const rows = await s.call<{ modelId: string; caps: { imageIn: boolean }; source: Record<string, string> }[]>('ai:caps:list');
    expect(rows.find((x) => x.modelId === 'llama-3.1-8b-instant')!.source.imageIn).toBe('tested');
    
    const dir = mkdtempSync(join(tmpdir(), 'aura-vis-'));
    const reg = new Registry({ logger: new Logger(join(dir, 'logs')), paths: { data: dir }, emit: () => undefined, confirm: async () => true });
    registerAiModule(reg, { vault: new Vault(join(dir, 'v.json'), { available: () => true, encrypt: (x) => x, decrypt: (x) => x }), getSystemContext: async () => '' });
    const p = ((await reg.invoke('ai:providers:save', { label: 'X', protocol: 'openai', baseUrl: base, enabled: true, local: false, defaultModel: null, params: { temperature: 0.2, maxTokens: 100 } })) as { data: { id: string } }).data;
    const r = (await reg.invoke('ai:vision:test', { providerId: p.id, modelId: 'qwen/qwen3.8-27b' })) as { data: { cause: string } };
    expect(r.data.cause).toBe('no-key');
  });
});


function agentSetup(s: Awaited<ReturnType<typeof setup>>, elements: { id: number; name: string; type: string; x: number; y: number; w: number; h: number }[] = []) {
  const acts: DeskAction[] = [];
  const desktop = {
    shot: vi.fn(async () => ({ b64: solidPng(16, 16, [10, 10, 10]).toString('base64'), width: 1280, height: 720, fullW: 2560, fullH: 1440, proc: 'Discord', title: 'Discord' })),
    ui: vi.fn(async () => ({ proc: 'Discord', title: 'Discord', fullW: 2560, fullH: 1440, elements })),
    act: vi.fn(async (a: DeskAction) => void acts.push(a)),
  };
  const confirm = vi.fn(async () => true);
  (s.reg.services as { confirm: unknown }).confirm = confirm;
  const agent = registerAgentModule(s.reg, { ai: s.ai, openExternal: async () => undefined, notify: () => undefined, desktop, shortcut: { register: () => true, unregister: () => undefined }, sleep: async () => undefined });
  return { agent, desktop, acts, confirm };
}
const J = (a: object) => JSON.stringify({ thought: 't', action: a });

describe('Test 3 — Qwen pilote vraiment (image transmise, action locale exécutée)', () => {
  it('mode vision : la capture part en PNG/JPEG data-URL vers Qwen, et l’action demandée est exécutée', async () => {
    const s = await setup('good');
    const t = agentSetup(s);
    scripted = [`<think>le bouton est au centre</think>${J({ type: 'click', x: 640, y: 360 })}`, J({ type: 'done', summary: 'ok' })];
    seen.length = 0;
    const r = await t.agent.run({ goal: 'Cliquer au centre' });
    expect(r).toMatchObject({ ok: true, steps: 2 });
    expect(t.acts).toEqual([{ kind: 'click', x: 1280, y: 720, button: 'left', count: 1 }]);
    expect(seen.filter((x) => x.model === 'qwen/qwen3.8-27b' && x.hasImage).length).toBe(2);
  });
});

describe('Test 4 — agent sans aucun modèle vision', () => {
  it('bascule en mode interface (texte) : aucune image envoyée, le clic part du numéro d’élément', async () => {
    const s = await setup('textonly');
    expect((await s.ai.visionStatus()).available).toBe(false);
    const t = agentSetup(s, [{ id: 1, name: 'Couper le micro', type: 'Button', x: 100, y: 200, w: 40, h: 20 }]);
    scripted = [J({ type: 'click_element', id: 1 }), J({ type: 'done', summary: 'Micro coupé' })];
    seen.length = 0;
    const r = await t.agent.run({ goal: 'Me mettre muet' });
    expect(r).toMatchObject({ ok: true, summary: 'Micro coupé' });
    expect(t.acts).toEqual([{ kind: 'click', x: 120, y: 210, button: 'left', count: 1 }]);
    expect(t.desktop.shot).not.toHaveBeenCalled();
    expect(seen.every((x) => !x.hasImage)).toBe(true);
    expect(seen[0]!.user).toContain('1 | Button | Couper le micro');
    expect(JSON.stringify(t.confirm.mock.calls[0])).toContain('sans image');
  });
  it('indique clairement « Vision indisponible » sans bloquer le reste', async () => {
    const s = await setup('textonly');
    const t = agentSetup(s);
    const caps = (await s.reg.invoke('agent:caps')) as { data: { message: string; ui: { available: boolean }; vision: { available: boolean } } };
    expect(caps.data.message).toBe('Vision indisponible — les actions texte et les automatisations locales restent utilisables.');
    expect(caps.data.ui.available).toBe(true);
    await expect(t.agent.run({ goal: 'Forcer la vision', mode: 'vision' })).rejects.toThrow(/Vision indisponible/);
  });
});

describe('Test 5 — scénario préconfiguré sans aucun appel IA', () => {
  it('exécute navigation, clic par nom, vérification : zéro requête vers le fournisseur', async () => {
    const s = await setup('textonly');
    const els = [{ id: 1, name: 'Couper le micro', type: 'Button', x: 10, y: 20, w: 30, h: 10 }];
    const t = agentSetup(s, els);
    seen.length = 0;
    const text = 'ouvrir discord://-/channels/123456789012345678/987654321098765432\nattendre 1\ntouches ctrl+shift+m\ncliquer "couper le micro"\nverifier "Couper le micro"';
    const r = await t.agent.runScript(text, { unattended: true, countdownMs: 0 });
    expect(r).toMatchObject({ ok: true, steps: 5 });
    expect(t.acts).toEqual([{ kind: 'keys', keys: '^+m' }, { kind: 'click', x: 25, y: 25, button: 'left', count: 1 }]);
    expect(seen).toHaveLength(0);
    expect(t.desktop.shot).not.toHaveBeenCalled();
  });
  it('échoue honnêtement si un élément est introuvable, et refuse un scénario invalide ou une fenêtre protégée', async () => {
    const s = await setup('textonly');
    const t = agentSetup(s, [{ id: 1, name: 'Autre bouton', type: 'Button', x: 0, y: 0, w: 10, h: 10 }]);
    const r = await t.agent.runScript('cliquer "Couper le micro"', { unattended: true, countdownMs: 0 });
    expect(r.ok).toBe(false);
    expect(r.summary).toMatch(/introuvable.*Autre bouton/);
    await expect(t.agent.runScript('format c:')).rejects.toThrow(/invalide/);
    t.desktop.ui.mockResolvedValue({ proc: 'powershell', title: 'x', fullW: 1, fullH: 1, elements: [] });
    expect((await t.agent.runScript('touches ctrl+a', { unattended: true, countdownMs: 0 })).summary).toMatch(/protégée|BLOQUE/);
    expect(t.acts).toEqual([]);
  });
  it('analyse le langage de scénario', () => {
    expect(parseDeskScript('# commentaire\nouvrir https://discord.com\nattendre 1500ms\nverifier absent "Erreur"')).toMatchObject({ ok: true });
    for (const bad of ['', 'ouvrir javascript:alert(1)', 'attendre abc', 'cliquer Couper', 'touches win+r', 'supprimer tout']) expect(parseDeskScript(bad).ok, bad).toBe(false);
    expect(findUiElement([{ id: 1, name: 'Micro coupé', type: 'Button', x: 0, y: 0, w: 1, h: 1 }], 'micro')?.id).toBe(1);
  });
});

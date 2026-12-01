import type { ChatMessage, ModelInfo, ProviderConfig } from '../../../shared/types';

export interface ChatOptions {
  provider: ProviderConfig;
  apiKey: string | null;
  model: string;
  messages: ChatMessage[];
  signal: AbortSignal;
  onChunk: (text: string) => void;
  
  idleMs?: number;
  
  onRetry?: (info: { attempt: number; max: number; status: number; delayMs: number }) => void;
  
  retryBaseMs?: number;
}

const trim = (u: string) => u.replace(/\/+$/, '');

function authHeaders(p: ProviderConfig, key: string | null): Record<string, string> {
  const h: Record<string, string> = { 'content-type': 'application/json' };
  if (p.protocol === 'anthropic') {
    if (key) h['x-api-key'] = key;
    h['anthropic-version'] = '2023-06-01';
  } else if (p.protocol === 'gemini') {
    if (key) h['x-goog-api-key'] = key;
  } else if (key) {
    h['authorization'] = `Bearer ${key}`;
  }
  return h;
}

async function httpError(res: Response): Promise<Error> {
  let body = '';
  try {
    body = (await res.text()).slice(0, 300);
  } catch {
    /* corps illisible */
  }
  return new Error(`HTTP ${res.status} ${res.statusText}${body ? ' — ' + body : ''}`);
}

export async function listModels(p: ProviderConfig, key: string | null, signal?: AbortSignal): Promise<ModelInfo[]> {
  const base = trim(p.baseUrl);
  const headers = authHeaders(p, key);
  if (p.protocol === 'gemini') {
    const res = await fetch(`${base}/models?pageSize=200`, { headers, signal });
    if (!res.ok) throw await httpError(res);
    const json = (await res.json()) as { models?: { name: string; displayName?: string; supportedGenerationMethods?: string[] }[] };
    return (json.models ?? [])
      .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
      .map((m) => ({ id: m.name.replace(/^models\//, ''), providerId: p.id, label: m.displayName ?? m.name }));
  }
  const res = await fetch(`${base}/models`, { headers, signal });
  if (!res.ok) throw await httpError(res);
  const json = (await res.json()) as { data?: { id: string; display_name?: string }[]; models?: { id?: string; name?: string }[] };
  const rows: { id: string; label: string }[] = json.data
    ? json.data.map((m) => ({ id: m.id, label: m.display_name || m.id }))
    : (json.models ?? []).map((m) => {
        const id = m.id ?? m.name ?? '';
        return { id, label: id };
      });
  return rows.filter((m) => m.id).map((m) => ({ id: m.id, providerId: p.id, label: m.label }));
}

/** Lit un flux SSE et appelle `onData` pour chaque ligne `data:`. Abandonne si le fournisseur reste muet trop longtemps. */
async function readSse(res: Response, onData: (data: string) => void, idleMs = 60_000): Promise<void> {
  if (!res.body) throw new Error('Réponse sans flux');
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    let timer: NodeJS.Timeout | undefined;
    const idle = new Promise<never>((_, rej) => {
      timer = setTimeout(() => rej(new Error(`Le fournisseur n’a rien envoyé depuis ${Math.round(idleMs / 1000)} s : requête abandonnée. Réessaie, ou choisis un autre modèle.`)), idleMs);
    });
    let r: ReadableStreamReadResult<Uint8Array>;
    try {
      r = await Promise.race([reader.read(), idle]);
    } catch (e) {
      void reader.cancel().catch(() => undefined);
      throw e;
    } finally {
      clearTimeout(timer);
    }
    if (r.done) break;
    buf += dec.decode(r.value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line.startsWith('data:')) onData(line.slice(5).trim());
    }
  }
  const rest = buf.trim();
  if (rest.startsWith('data:')) onData(rest.slice(5).trim());
}

const parseJson = <T>(d: string): T | null => {
  try {
    return JSON.parse(d) as T;
  } catch {
    return null; // événement non JSON ignoré
  }
};

interface RetryOpts {
  onRetry?: ChatOptions['onRetry'];
  baseMs?: number;
}

const RETRY_STATUS = new Set([500, 502, 503, 504]);
const MAX_ATTEMPTS = 4;

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new Error('Interrompu'));
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new Error('Interrompu'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });

/** Une requête POST avec délai d'attente sur les en-têtes. */
async function postOnce(url: string, headers: Record<string, string>, body: unknown, signal: AbortSignal, idleMs: number): Promise<Response> {
  const ac = new AbortController();
  const onAbort = () => ac.abort();
  if (signal.aborted) ac.abort();
  else signal.addEventListener('abort', onAbort, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ac.abort();
  }, idleMs);
  try {
    return await fetch(url, { method: 'POST', headers, signal: ac.signal, body: JSON.stringify(body) });
  } catch (e) {
    if (timedOut) throw new Error(`Le fournisseur n’a pas répondu en ${Math.round(idleMs / 1000)} s : requête abandonnée. Réessaie, ou choisis un autre modèle.`);
    throw e;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

/**
 * POST avec nouvelles tentatives automatiques quand le fournisseur est momentanément surchargé (HTTP 500/502/503/504,
 * ou 429 avec un « Retry-After » court). Aucune tentative après le premier mot reçu : seule la requête initiale est rejouée.
 */
async function post(url: string, headers: Record<string, string>, body: unknown, signal: AbortSignal, idleMs = 60_000, retry: RetryOpts = {}): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    const res = await postOnce(url, headers, body, signal, idleMs);
    const after = Number(res.headers.get('retry-after'));
    const retryable = RETRY_STATUS.has(res.status) || (res.status === 429 && Number.isFinite(after) && after > 0 && after <= 20);
    if (res.ok || !retryable || attempt >= MAX_ATTEMPTS) return res;
    void res.body?.cancel().catch(() => undefined);
    const base = retry.baseMs ?? 1500;
    const delayMs = Number.isFinite(after) && after > 0 ? Math.min(after * 1000, 20_000) : Math.round(base * 2 ** (attempt - 1) * (0.85 + Math.random() * 0.3));
    retry.onRetry?.({ attempt: attempt + 1, max: MAX_ATTEMPTS, status: res.status, delayMs });
    await sleep(delayMs, signal);
  }
}

export async function chatStream(o: ChatOptions): Promise<{ inputTokens?: number; outputTokens?: number }> {
  const { provider: p, apiKey, model, signal, idleMs } = o;
  const retry: RetryOpts = { onRetry: o.onRetry, baseMs: o.retryBaseMs };
  // Les fournisseurs refusent les messages vides (ex. une réponse interrompue plus tôt) : on ne les envoie pas.
  const messages = o.messages.filter((m) => m.content.trim().length > 0);
  let chunks = 0;
  const onChunk = (t: string) => {
    chunks++;
    o.onChunk(t);
  };
  const emptyError = (why: string) => new Error(`Réponse vide du fournisseur${why ? ` (${why})` : ''}.`);
  const base = trim(p.baseUrl);
  const headers = authHeaders(p, apiKey);
  const usage: { inputTokens?: number; outputTokens?: number } = {};

  if (p.protocol === 'anthropic') {
    const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    const res = await post(`${base}/messages`, headers, {
        model,
        max_tokens: p.params.maxTokens,
        temperature: p.params.temperature,
        stream: true,
        ...(system ? { system } : {}),
        messages: messages.filter((m) => m.role !== 'system'),
      }, signal, idleMs, retry);
    if (!res.ok) throw await httpError(res);
    await readSse(res, (d) => {
      const ev = parseJson<{
        type: string;
        delta?: { type?: string; text?: string };
        usage?: { output_tokens?: number };
        message?: { usage?: { input_tokens?: number } };
        error?: { message?: string };
      }>(d);
      if (!ev) return;
      if (ev.type === 'error') throw new Error(`Erreur du fournisseur : ${ev.error?.message ?? 'inconnue'}`);
      if (ev.type === 'content_block_delta' && ev.delta?.text) onChunk(ev.delta.text);
      if (ev.type === 'message_start' && ev.message?.usage?.input_tokens) usage.inputTokens = ev.message.usage.input_tokens;
      if (ev.type === 'message_delta' && ev.usage?.output_tokens) usage.outputTokens = ev.usage.output_tokens;
    }, idleMs);
    if (chunks === 0) throw emptyError('');
    return usage;
  }

  if (p.protocol === 'gemini') {
    const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    const res = await post(`${base}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, headers, {
        ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
        contents: messages
          .filter((m) => m.role !== 'system')
          .map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
        // Les modèles Gemini à raisonnement comptent leur réflexion dans la limite : on garde une marge pour qu'il reste de la place pour la réponse.
        generationConfig: { temperature: p.params.temperature, maxOutputTokens: Math.max(p.params.maxTokens, 8192) },
      }, signal, idleMs, retry);
    if (!res.ok) throw await httpError(res);
    let finish = '';
    let blocked = '';
    await readSse(res, (d) => {
      const ev = parseJson<{
        candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }[] | { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
        promptFeedback?: { blockReason?: string };
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
        error?: { message?: string; code?: number };
      }>(d);
      if (!ev) return;
      if (ev.error) throw new Error(`Erreur du fournisseur${ev.error.code ? ` (${ev.error.code})` : ''} : ${ev.error.message ?? 'inconnue'}`);
      if (ev.promptFeedback?.blockReason) blocked = ev.promptFeedback.blockReason;
      const cand = ev.candidates?.[0];
      if (cand?.finishReason) finish = cand.finishReason;
      const content = cand?.content as { parts?: { text?: string; thought?: boolean }[] } | undefined;
      // Les « pensées » internes des modèles à raisonnement ne sont pas la réponse.
      const text = content?.parts?.filter((x) => !x.thought).map((x) => x.text ?? '').join('') ?? '';
      if (text) onChunk(text);
      if (ev.usageMetadata) {
        usage.inputTokens = ev.usageMetadata.promptTokenCount;
        usage.outputTokens = ev.usageMetadata.candidatesTokenCount;
      }
    }, idleMs);
    if (chunks === 0) {
      if (blocked) throw emptyError(`demande bloquée par Google : ${blocked}`);
      if (finish === 'MAX_TOKENS') throw emptyError('toute la limite de jetons a été consommée par la réflexion du modèle ; augmente « jetons max » du fournisseur dans Modèles IA');
      throw emptyError(finish ? `fin : ${finish}` : '');
    }
    return usage;
  }

  // Protocole compatible OpenAI (OpenAI, DeepSeek, Mistral, Groq, OpenRouter, Hugging Face, Ollama, LM Studio…)
  const res = await post(`${base}/chat/completions`, headers, {
      model,
      messages,
      stream: true,
      temperature: p.params.temperature,
      max_tokens: p.params.maxTokens,
      stream_options: { include_usage: true },
    }, signal, idleMs, retry);
  if (!res.ok) throw await httpError(res);
  await readSse(res, (d) => {
    if (d === '[DONE]') return;
    const ev = parseJson<{
      choices?: { delta?: { content?: string } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
      error?: { message?: string };
    }>(d);
    if (!ev) return;
    if (ev.error) throw new Error(`Erreur du fournisseur : ${ev.error.message ?? 'inconnue'}`);
    const t = ev.choices?.[0]?.delta?.content;
    if (t) onChunk(t);
    if (ev.usage) {
      usage.inputTokens = ev.usage.prompt_tokens;
      usage.outputTokens = ev.usage.completion_tokens;
    }
  }, idleMs);
  if (chunks === 0) throw emptyError('');
  return usage;
}

export interface VisionMsg {
  role: 'system' | 'user' | 'assistant';
  text: string;
  /** Image en base64 (sans préfixe data:), jointe à ce message. */
  imageB64?: string;
  /** Type de l'image (défaut : image/jpeg). */
  imageMime?: 'image/jpeg' | 'image/png';
}

/** Retire les blocs de raisonnement « <think>…</think> » que certains modèles (Qwen, DeepSeek) mettent dans leur réponse. */
export function stripThink(t: string): string {
  return t.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*?<\/think>/i, '').trim();
}

/** Une réponse complète (sans flux), avec images possibles : sert au mode agent (capture d'écran → décision). */
export async function completeOnce(o: { provider: ProviderConfig; apiKey: string | null; model: string; messages: VisionMsg[]; signal: AbortSignal; maxTokens?: number }): Promise<{ text: string; inputTokens?: number; outputTokens?: number }> {
  const { provider: p, apiKey, model, signal } = o;
  const base = trim(p.baseUrl);
  const headers = authHeaders(p, apiKey);
  const maxTokens = o.maxTokens ?? 2000;
  const system = o.messages.filter((m) => m.role === 'system').map((m) => m.text).join('\n\n');
  const turns = o.messages.filter((m) => m.role !== 'system');

  if (p.protocol === 'anthropic') {
    const res = await post(`${base}/messages`, headers, {
      model, max_tokens: maxTokens, temperature: 0.2, ...(system ? { system } : {}),
      messages: turns.map((m) => ({ role: m.role, content: [...(m.imageB64 ? [{ type: 'image', source: { type: 'base64', media_type: m.imageMime ?? 'image/jpeg', data: m.imageB64 } }] : []), { type: 'text', text: m.text }] })),
    }, signal, 90_000);
    if (!res.ok) throw await httpError(res);
    const j = (await res.json()) as { content?: { type: string; text?: string }[]; usage?: { input_tokens?: number; output_tokens?: number } };
    return { text: stripThink((j.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('')), inputTokens: j.usage?.input_tokens, outputTokens: j.usage?.output_tokens };
  }
  if (p.protocol === 'gemini') {
    const res = await post(`${base}/models/${encodeURIComponent(model)}:generateContent`, headers, {
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      contents: turns.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [...(m.imageB64 ? [{ inlineData: { mimeType: m.imageMime ?? 'image/jpeg', data: m.imageB64 } }] : []), { text: m.text }] })),
      generationConfig: { temperature: 0.2, maxOutputTokens: Math.max(maxTokens, 4096) },
    }, signal, 90_000);
    if (!res.ok) throw await httpError(res);
    const j = (await res.json()) as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[]; usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number } };
    return { text: (j.candidates?.[0]?.content?.parts ?? []).filter((x) => !x.thought).map((x) => x.text ?? '').join(''), inputTokens: j.usageMetadata?.promptTokenCount, outputTokens: j.usageMetadata?.candidatesTokenCount };
  }
  const res = await post(`${base}/chat/completions`, headers, {
    model, temperature: 0.2, max_tokens: maxTokens,
    messages: o.messages.map((m) => ({ role: m.role, content: m.imageB64 ? [{ type: 'text', text: m.text }, { type: 'image_url', image_url: { url: `data:${m.imageMime ?? 'image/jpeg'};base64,${m.imageB64}` } }] : m.text })),
  }, signal, 90_000);
  if (!res.ok) throw await httpError(res);
  const j = (await res.json()) as { choices?: { message?: { content?: string | { type?: string; text?: string }[] | null }; finish_reason?: string }[]; usage?: { prompt_tokens?: number; completion_tokens?: number }; error?: { message?: string } };
  if (j.error) throw new Error(`Erreur du fournisseur : ${j.error.message ?? 'inconnue'}`);
  const c = j.choices?.[0]?.message?.content;
  const raw = typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => x.text ?? '').join('') : '';
  return { text: stripThink(raw), inputTokens: j.usage?.prompt_tokens, outputTokens: j.usage?.completion_tokens };
}

/**
 * Sonde d'appel d'outils (protocole OpenAI) : demande au modèle d'appeler une fonction locale fictive « set_color »
 * et vérifie qu'il renvoie bien un appel structuré (tool_calls), pas du texte.
 */
export async function probeToolCall(o: { provider: ProviderConfig; apiKey: string | null; model: string; signal: AbortSignal }): Promise<boolean> {
  if (o.provider.protocol !== 'openai') throw new Error('Sonde d’outils disponible pour le protocole OpenAI uniquement.');
  const res = await post(`${trim(o.provider.baseUrl)}/chat/completions`, authHeaders(o.provider, o.apiKey), {
    model: o.model, temperature: 0, max_tokens: 800,
    messages: [{ role: 'user', content: 'Appelle la fonction set_color avec la couleur "rouge". N’écris aucun texte.' }],
    tools: [{ type: 'function', function: { name: 'set_color', description: 'Définit une couleur', parameters: { type: 'object', properties: { color: { type: 'string' } }, required: ['color'] } } }],
    tool_choice: 'auto',
  }, o.signal, 60_000);
  if (!res.ok) throw await httpError(res);
  const j = (await res.json()) as { choices?: { message?: { tool_calls?: { function?: { name?: string; arguments?: string } }[] } }[] };
  return (j.choices?.[0]?.message?.tool_calls ?? []).some((t) => t.function?.name === 'set_color');
}

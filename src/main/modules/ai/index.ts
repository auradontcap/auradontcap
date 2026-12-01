import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import type { ChatEvent, DataSentRecord, ModelInfo, ProviderConfig, TaskRouting } from '../../../shared/types';
import { JsonStore } from '../../core/store';
import type { Vault } from '../../core/vault';
import type { Registry } from '../../core/registry';
import { chatStream, completeOnce, listModels, probeToolCall } from './client';
import { CAUSE_LABEL, NON_CHAT, classifyAiError, resolveCaps, visionRank, type CapRecord, type ModelCaps, type VisionCause } from '../../../shared/capabilities';
import { TEST_COLORS, answerMatches, solidPng } from './testimage';
import { KEY_PAGES, PRESETS, pickDefaultModel } from './presets';
import { resolveModel } from './router';
import { isAllowedProviderUrl } from './url';

interface AiState {
  providers: ProviderConfig[];
  routing: TaskRouting;
  dataSent: DataSentRecord[];
  
  caps?: Record<string, CapRecord>;
  
  visionModel?: { providerId: string; modelId: string } | null;
}

const TASKS = ['conversation', 'code', 'reasoning', 'documents', 'system'] as const;

const providerInput = z.object({
  id: z.string().optional(),
  label: z.string().min(1).max(80),
  protocol: z.enum(['openai', 'anthropic', 'gemini']),
  baseUrl: z.string().max(300).refine(isAllowedProviderUrl, 'URL invalide : https requis (http autorisé uniquement en local)'),
  enabled: z.boolean(),
  local: z.boolean(),
  defaultModel: z.string().max(200).nullable(),
  params: z.object({ temperature: z.number().min(0).max(2), maxTokens: z.number().int().min(16).max(200000) }),
});

export interface AiApi {
  
  keyForHost: (host: string) => string | null;
  
  noteSent: (host: string, category: string, approx: number) => void;
  
  visionTarget: (pref?: { providerId: string; modelId: string }) => Promise<{ provider: ProviderConfig; apiKey: string | null; model: string } | null>;
  
  textTarget: () => Promise<{ provider: ProviderConfig; apiKey: string | null; model: string } | null>;
  
  visionStatus: () => Promise<{ available: boolean; model: string | null; provider: string | null; source: string | null; reason: string }>;
  
  noteVision: (providerId: string, model: string, bytes: number, category?: string) => void;
}

export function registerAiModule(
  reg: Registry,
  deps: { vault: Vault;  openExternal?: (url: string) => Promise<void> | void; getSystemContext: () => Promise<string>; getMemoryContext?: () => { text: string; count: number; truncated: boolean };  retryBaseMs?: number },
): AiApi {
  const { logger, emit, paths } = reg.services;
  const state = new JsonStore<AiState>(join(paths.data, 'ai.json'), {
    providers: [],
    routing: { overrides: {}, autoSelect: true },
    dataSent: [],
  });
  const modelCache = new Map<string, ModelInfo[]>();
  const streams = new Map<string, AbortController>();

  const find = (id: string): ProviderConfig => {
    const p = state.get().providers.find((x) => x.id === id);
    if (!p) throw new Error('Fournisseur introuvable');
    return p;
  };
  const keyOf = (p: ProviderConfig): string | null => {
    if (!p.activeKeyId) return null;
    return deps.vault.get(`${p.id}:${p.activeKeyId}`);
  };
  const noteError = (id: string, message: string | null) =>
    state.update((d) => {
      const p = d.providers.find((x) => x.id === id);
      if (p) p.lastError = message ? { at: Date.now(), message } : null;
    });

  async function allModels(refresh: boolean): Promise<ModelInfo[]> {
    const out: ModelInfo[] = [];
    await Promise.all(
      state.get().providers.filter((p) => p.enabled).map(async (p) => {
        if (!refresh && modelCache.has(p.id)) {
          out.push(...modelCache.get(p.id)!);
          return;
        }
        try {
          const m = await listModels(p, keyOf(p), AbortSignal.timeout(15000));
          modelCache.set(p.id, m);
          out.push(...m);
        } catch (e) {
          noteError(p.id, e instanceof Error ? e.message : String(e));
        }
      }),
    );
    return out;
  }

  reg.handle('ai:providers:list', null, () => state.get().providers);
  reg.handle('ai:providers:presets', null, () => PRESETS);

  reg.handle('ai:providers:save', providerInput, (input) => {
    let saved: ProviderConfig | undefined;
    state.update((d) => {
      const existing = input.id ? d.providers.find((p) => p.id === input.id) : undefined;
      if (existing) {
        Object.assign(existing, { ...input, id: existing.id });
        saved = existing;
      } else {
        saved = { ...input, id: randomUUID(), keys: [], activeKeyId: null, lastError: null };
        d.providers.push(saved);
      }
    });
    modelCache.delete(saved!.id);
    logger.audit('ai', `Fournisseur enregistré : ${saved!.label}`);
    return saved;
  });

  reg.handle('ai:providers:remove', z.object({ id: z.string() }), ({ id }) => {
    const p = find(id);
    for (const k of p.keys) deps.vault.delete(`${p.id}:${k.id}`);
    state.update((d) => {
      d.providers = d.providers.filter((x) => x.id !== id);
      for (const t of TASKS) if (d.routing.overrides[t]?.startsWith(id + '::')) delete d.routing.overrides[t];
    });
    modelCache.delete(id);
    logger.audit('ai', `Fournisseur supprimé : ${p.label}`);
    return true;
  });

  reg.handle('ai:providers:addKey', z.object({ providerId: z.string(), label: z.string().min(1).max(60), secret: z.string().min(4).max(500) }), (i) => {
    const p = find(i.providerId);
    const keyId = randomUUID();
    deps.vault.set(`${p.id}:${keyId}`, i.secret.trim());
    state.update((d) => {
      const t = d.providers.find((x) => x.id === p.id)!;
      t.keys.push({ id: keyId, label: i.label });
      if (!t.activeKeyId) t.activeKeyId = keyId;
    });
    modelCache.delete(p.id);
    logger.audit('ai', `Clé ajoutée pour ${p.label} (${i.label})`);
    return true;
  });

  reg.handle('ai:providers:removeKey', z.object({ providerId: z.string(), keyId: z.string() }), (i) => {
    const p = find(i.providerId);
    deps.vault.delete(`${p.id}:${i.keyId}`);
    state.update((d) => {
      const t = d.providers.find((x) => x.id === p.id)!;
      t.keys = t.keys.filter((k) => k.id !== i.keyId);
      if (t.activeKeyId === i.keyId) t.activeKeyId = t.keys[0]?.id ?? null;
    });
    modelCache.delete(p.id);
    logger.audit('ai', `Clé supprimée pour ${p.label}`);
    return true;
  });

  reg.handle('ai:providers:setActiveKey', z.object({ providerId: z.string(), keyId: z.string() }), (i) => {
    find(i.providerId);
    state.update((d) => {
      const t = d.providers.find((x) => x.id === i.providerId)!;
      if (t.keys.some((k) => k.id === i.keyId)) t.activeKeyId = i.keyId;
    });
    modelCache.delete(i.providerId);
    return true;
  });

  reg.handle('ai:providers:test', z.object({ id: z.string() }), async ({ id }) => {
    const p = find(id);
    const t0 = Date.now();
    try {
      const m = await listModels(p, keyOf(p), AbortSignal.timeout(15000));
      modelCache.set(p.id, m);
      noteError(p.id, null);
      return { ok: true as const, models: m.length, ms: Date.now() - t0 };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      noteError(p.id, message);
      return { ok: false as const, error: message };
    }
  });

  // Test réel d'un modèle : envoie un court message fixe et mesure la réponse. Consigné dans le journal des données envoyées.
  reg.handle('ai:providers:probe', z.object({ id: z.string(), modelId: z.string().min(1).max(200) }), async ({ id, modelId }) => {
    const p = find(id);
    const t0 = Date.now();
    const ac = new AbortController();
    let text = '';
    const messages = [{ role: 'user' as const, content: 'Réponds uniquement par le mot : OK' }];
    state.update((d) => {
      d.dataSent.push({ at: Date.now(), providerId: p.id, providerLabel: p.label, local: p.local, model: modelId, categories: ['test de connexion (message fixe)'], approxChars: messages[0]!.content.length });
    });
    try {
      await chatStream({ provider: p, apiKey: keyOf(p), model: modelId, messages, signal: ac.signal, idleMs: 30_000, onChunk: (t) => void (text += t) });
      noteError(p.id, null);
      return { ok: true as const, reply: text.trim().slice(0, 200), ms: Date.now() - t0 };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      noteError(p.id, message);
      return { ok: false as const, error: message, ms: Date.now() - t0 };
    }
  });

  reg.handle('ai:providers:keyPage', z.object({ presetId: z.string().max(40) }), async ({ presetId }) => {
    const url = KEY_PAGES[presetId];
    if (!url || !deps.openExternal) throw new Error('Page indisponible pour ce fournisseur.');
    await deps.openExternal(url);
    return url;
  });
  reg.handle('ai:providers:pickModel', z.object({ presetId: z.string().max(40), ids: z.array(z.string().max(200)).max(1000) }), ({ presetId, ids }) => pickDefaultModel(presetId, ids));
  reg.handle('ai:models:list', z.object({ refresh: z.boolean().optional() }), ({ refresh }) => allModels(refresh ?? false));

  reg.handle('ai:routing:get', null, () => state.get().routing);
  reg.handle(
    'ai:routing:set',
    z.object({ overrides: z.record(z.enum(TASKS), z.string()), autoSelect: z.boolean() }),
    (input) => {
      state.update((d) => {
        d.routing = { overrides: input.overrides, autoSelect: input.autoSelect };
      });
      return state.get().routing;
    },
  );
  reg.handle('ai:routing:resolve', z.object({ task: z.enum(TASKS) }), async ({ task }) =>
    resolveModel(task, state.get().routing, state.get().providers, await allModels(false)),
  );

  reg.handle('ai:datasent:list', null, () => state.get().dataSent.slice(-200).reverse());

  reg.handle(
    'ai:chat:start',
    z.object({
      streamId: z.string().min(1),
      task: z.enum(TASKS),
      messages: z.array(z.object({ role: z.enum(['system', 'user', 'assistant']), content: z.string().max(200000) })).min(1),
      includeSystemContext: z.boolean(),
      useMemory: z.boolean().optional(),
      /** Si le modèle reste surchargé, essayer un autre modèle du même fournisseur (avant tout mot reçu). */
      fallback: z.boolean().optional(),
      target: z.object({ providerId: z.string(), modelId: z.string() }).optional(),
    }),
    async (req) => {
      const target = req.target
        ? { ...req.target, reason: 'sélection explicite' }
        : resolveModel(req.task, state.get().routing, state.get().providers, await allModels(false));
      if (!target) throw new Error('Aucun modèle disponible : ajoutez un fournisseur actif et testez sa connexion.');
      const provider = find(target.providerId);
      if (!provider.enabled) throw new Error('Ce fournisseur est désactivé.');

      const messages = [...req.messages];
      const categories = ['messages'];
      if (req.includeSystemContext) {
        const ctx = await deps.getSystemContext();
        messages.unshift({
          role: 'system',
          content: `Mesures système fournies par AURADONTCAP (données réelles, ne rien inventer au-delà) :\n${ctx}`,
        });
        categories.push('résumé système');
      }

      if (req.useMemory && deps.getMemoryContext) {
        const mem = deps.getMemoryContext();
        if (mem.count > 0) {
          messages.unshift({ role: 'system', content: mem.text });
          categories.push(`mémoire (${mem.count} élément${mem.count > 1 ? 's' : ''})`);
        }
      }

      const ac = new AbortController();
      streams.set(req.streamId, ac);
      const send = (e: Omit<ChatEvent, 'streamId'>) => emit('ai:chat:event', { streamId: req.streamId, ...e });

      state.update((d) => {
        d.dataSent.push({
          at: Date.now(),
          providerId: provider.id,
          providerLabel: provider.label,
          local: provider.local,
          model: target.modelId,
          categories,
          approxChars: messages.reduce((n, m) => n + m.content.length, 0),
        });
        if (d.dataSent.length > 1000) d.dataSent.splice(0, d.dataSent.length - 1000);
      });

      const OVERLOAD = /HTTP (429|500|502|503|504)/;
      const run = async (model: string, allowFallback: boolean): Promise<void> => {
        let words = 0;
        try {
          const usage = await chatStream({
            provider,
            apiKey: keyOf(provider),
            model,
            messages,
            signal: ac.signal,
            retryBaseMs: deps.retryBaseMs,
            onChunk: (text) => {
              words++;
              send({ type: 'chunk', text });
            },
            onRetry: ({ attempt, max, status, delayMs }) =>
              send({ type: 'notice', text: `${provider.label} est momentanément surchargé (HTTP ${status}) : nouvelle tentative ${attempt}/${max} dans ${Math.max(1, Math.round(delayMs / 1000))} s…` }),
          });
          send({ type: 'done', usage });
        } catch (e) {
          const message = ac.signal.aborted ? 'Interrompu' : e instanceof Error ? e.message : String(e);
          if (!ac.signal.aborted) noteError(provider.id, message);
          // Repli : même fournisseur, autre modèle, seulement si rien n'a encore été reçu (jamais de réponse mélangée).
          if (allowFallback && words === 0 && !ac.signal.aborted && OVERLOAD.test(message)) {
            const others = (await allModels(false)).filter((m) => m.providerId === provider.id && m.id !== model);
            const alt = resolveModel(req.task, { overrides: {}, autoSelect: true }, [provider], others);
            if (alt) {
              send({ type: 'notice', text: `« ${model} » reste indisponible : bascule automatique sur « ${alt.modelId} » (même fournisseur).`, meta: `${provider.label} · ${alt.modelId} · repli automatique (${model} surchargé)` });
              state.update((d) => {
                d.dataSent.push({ at: Date.now(), providerId: provider.id, providerLabel: provider.label, local: provider.local, model: alt.modelId, categories: [...categories, 'repli automatique'], approxChars: messages.reduce((n, m) => n + m.content.length, 0) });
              });
              return run(alt.modelId, false);
            }
          }
          const hint = ac.signal.aborted ? '' : /HTTP (404|410)/.test(message)
            ? `\n\n→ Le modèle « ${model} » semble indisponible chez ${provider.label}. Choisis-en un autre dans la liste « Modèle » sous la zone de saisie (bouton ↻ pour actualiser).`
            : OVERLOAD.test(message)
              ? `\n\n→ ${provider.label} est surchargé ou limite ton quota malgré plusieurs tentatives${req.fallback ? ' (et aucun autre modèle n’a pu prendre le relais)' : ''}. Réessaie dans un moment, ou choisis un autre modèle (ex. une version « flash-lite ») dans la liste « Modèle ».`
              : '';
          send({ type: 'error', error: message + hint });
        }
      };
      void run(target.modelId, req.fallback === true).finally(() => streams.delete(req.streamId));

      return { providerId: provider.id, providerLabel: provider.label, modelId: target.modelId, reason: target.reason };
    },
  );

  reg.handle('ai:chat:cancel', z.object({ streamId: z.string() }), ({ streamId }) => {
    streams.get(streamId)?.abort();
    return true;
  });

  reg.onDispose(() => streams.forEach((c) => c.abort()));

  const capKey = (providerId: string, modelId: string) => `${providerId}::${modelId}`;
  const capsOf = (providerId: string, modelId: string) => resolveCaps(modelId, state.get().caps?.[capKey(providerId, modelId)]);
  const pack = (p: ProviderConfig, model: string) => ({ provider: p, apiKey: keyOf(p), model });

  /** Choix du modèle vision : demandé > réglé dans l'appli > meilleur candidat par provenance de la capacité (test réel d'abord). */
  const pickVision = async (pref?: { providerId: string; modelId: string }) => {
    const providers = state.get().providers.filter((p) => p.enabled);
    const want = pref ?? state.get().visionModel ?? undefined;
    if (want) {
      const p = providers.find((x) => x.id === want.providerId);
      if (p) return { ...pack(p, want.modelId), source: pref ? 'demandé' : 'choisi dans les réglages' };
    }
    const models = await allModels(false);
    const ranked = models
      .map((m) => ({ m, r: visionRank(capsOf(m.providerId, m.id)) }))
      .filter((x) => x.r > 0 && providers.some((p) => p.id === x.m.providerId))
      .sort((a, b) => b.r - a.r);
    const best = ranked[0];
    if (!best) return null;
    const p = providers.find((x) => x.id === best.m.providerId)!;
    return { ...pack(p, best.m.id), source: ['', 'déduit du nom', 'catalogue', 'réglé par toi', 'testé pour de vrai'][best.r]! };
  };
  const visionTarget: AiApi['visionTarget'] = async (pref) => {
    const t = await pickVision(pref);
    return t ? { provider: t.provider, apiKey: t.apiKey, model: t.model } : null;
  };
  const textTarget: AiApi['textTarget'] = async () => {
    const st = state.get();
    const models = await allModels(false);
    const providers = st.providers.filter((p) => p.enabled);
    const r = resolveModel('system', st.routing, providers, models.filter((m) => !NON_CHAT.test(m.id)));
    const p = r && providers.find((x) => x.id === r.providerId);
    return r && p ? pack(p, r.modelId) : null;
  };
  const visionStatus: AiApi['visionStatus'] = async () => {
    if (!state.get().providers.some((p) => p.enabled)) return { available: false, model: null, provider: null, source: null, reason: 'Aucun fournisseur d’IA actif.' };
    const t = await pickVision();
    if (!t) return { available: false, model: null, provider: null, source: null, reason: 'Aucun modèle à entrée image connu parmi tes fournisseurs. Choisis ton modèle vision dans Modèles IA, puis lance le test.' };
    return { available: true, model: t.model, provider: t.provider.label, source: t.source, reason: '' };
  };

  reg.handle('ai:caps:list', null, async () => {
    const models = await allModels(false);
    return models.map((m) => {
      const r = capsOf(m.providerId, m.id);
      return { providerId: m.providerId, modelId: m.id, caps: r.caps, source: r.source, note: r.note, tested: state.get().caps?.[capKey(m.providerId, m.id)]?.tested ?? null };
    });
  });
  reg.handle('ai:caps:set', z.object({ providerId: z.string(), modelId: z.string().min(1).max(200), caps: z.record(z.string(), z.boolean()) }), (i) => {
    const allowed = new Set(['textIn', 'textOut', 'imageIn', 'vision', 'tools', 'json', 'reasoning']);
    state.update((d) => {
      d.caps ??= {};
      const rec = (d.caps[capKey(i.providerId, i.modelId)] ??= {});
      rec.declared = { ...rec.declared };
      for (const [k, v] of Object.entries(i.caps)) if (allowed.has(k)) (rec.declared as Record<string, boolean>)[k] = v;
      // Un réglage manuel de l'entrée image remplace un ancien résultat de test : il faut retester pour le confirmer.
      if ('imageIn' in i.caps || 'vision' in i.caps) delete rec.tested;
    });
    logger.audit('ai', `Capacités réglées : ${i.modelId} (${Object.keys(i.caps).join(', ')})`);
    return true;
  });
  reg.handle('ai:vision:set', z.object({ providerId: z.string(), modelId: z.string().min(1).max(200) }).nullable(), (i) => {
    state.update((d) => { d.visionModel = i; });
    logger.audit('ai', i ? `Modèle vision choisi : ${i.modelId}` : 'Modèle vision : sélection automatique');
    return true;
  });
  reg.handle('ai:vision:status', null, () => visionStatus());

  // Diagnostic réel : clé → accès au fournisseur → modèle présent → vraie image envoyée → réponse vérifiée (→ appel d'outil).
  reg.handle('ai:vision:test', z.object({ providerId: z.string(), modelId: z.string().min(1).max(200) }), async ({ providerId, modelId }) => {
    const p = find(providerId);
    type Step = { id: string; label: string; ok: boolean | null; detail: string };
    const steps: Step[] = [];
    let cause: VisionCause = 'ok';
    const fail = (c: VisionCause, id: string, label: string, detail: string) => { cause = c; steps.push({ id, label, ok: false, detail }); };
    const t0 = Date.now();
    const key = keyOf(p);
    const finish = (image?: boolean, tools?: boolean) => {
      // Seules les pannes qui prouvent l'état du modèle (image) sont mémorisées ; une panne réseau ou de clé n'invalide rien.
      const definitive = cause === 'ok' || cause === 'no-image-support' || cause === 'wrong-answer';
      state.update((d) => {
        d.caps ??= {};
        const rec = (d.caps[capKey(p.id, modelId)] ??= {});
        rec.tested = { at: Date.now(), ...(definitive && image !== undefined ? { image } : { ...(rec.tested?.image !== undefined ? { image: rec.tested.image } : {}) }), ...(tools !== undefined ? { tools } : rec.tested?.tools !== undefined ? { tools: rec.tested.tools } : {}), cause, detail: CAUSE_LABEL[cause] };
      });
      logger.audit('ai', `Test vision ${p.label} · ${modelId} : ${cause}`);
      return { ok: cause === 'ok', cause, message: CAUSE_LABEL[cause], steps, ms: Date.now() - t0 };
    };

    if (!p.local && !key) { fail('no-key', 'key', 'Clé API', 'Aucune clé enregistrée.'); return finish(); }
    steps.push({ id: 'key', label: 'Clé API', ok: true, detail: p.local ? 'Fournisseur local : aucune clé nécessaire.' : 'Clé présente (la validité est vérifiée à l’étape suivante).' });

    try {
      const m = await listModels(p, key, AbortSignal.timeout(15000));
      modelCache.set(p.id, m);
      steps.push({ id: 'api', label: 'Accès au fournisseur', ok: true, detail: `${m.length} modèle(s) listé(s).` });
      if (m.length && !m.some((x) => x.id === modelId)) { fail('model-missing', 'model', 'Modèle chez le fournisseur', `« ${modelId} » ne figure pas dans la liste du fournisseur.`); return finish(); }
      steps.push({ id: 'model', label: 'Modèle chez le fournisseur', ok: true, detail: `« ${modelId} » est bien listé.` });
    } catch (e) {
      const c = classifyAiError(e instanceof Error ? e.message : String(e), false);
      fail(c === 'config' ? 'api-unreachable' : c, 'api', 'Accès au fournisseur', e instanceof Error ? e.message : String(e));
      return finish();
    }

    const color = TEST_COLORS[Math.floor(Math.random() * TEST_COLORS.length)]!;
    const png = solidPng(192, 192, color.rgb);
    state.update((d) => {
      d.dataSent.push({ at: Date.now(), providerId: p.id, providerLabel: p.label, local: p.local, model: modelId, categories: ['test de vision (image unie générée par l’application)'], approxChars: png.length });
    });
    let image: boolean | undefined;
    try {
      const r = await completeOnce({
        provider: p, apiKey: key, model: modelId, signal: AbortSignal.timeout(60_000), maxTokens: 1500,
        messages: [{ role: 'user', imageB64: png.toString('base64'), imageMime: 'image/png', text: 'Quelle est la couleur de cette image ? Réponds par un seul mot parmi : rouge, vert, bleu, jaune.' }],
      });
      const ans = r.text.trim();
      if (!ans) { fail('empty-answer', 'image', 'Image envoyée et analysée', 'Réponse vide.'); }
      else if (answerMatches(ans, color)) { image = true; steps.push({ id: 'image', label: 'Image envoyée et analysée', ok: true, detail: `Image ${color.fr} envoyée ; réponse du modèle : « ${ans.slice(0, 80)} ».` }); }
      else { image = false; fail('wrong-answer', 'image', 'Image envoyée et analysée', `Image ${color.fr} envoyée ; réponse du modèle : « ${ans.slice(0, 80)} ».`); }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const c = classifyAiError(msg, true);
      if (c === 'no-image-support') image = false;
      fail(c, 'image', 'Image envoyée et analysée', msg);
    }
    let tools: boolean | undefined;
    if (cause === 'ok' && p.protocol === 'openai') {
      try {
        tools = await probeToolCall({ provider: p, apiKey: key, model: modelId, signal: AbortSignal.timeout(60_000) });
        steps.push({ id: 'tools', label: 'Appel d’outils', ok: tools, detail: tools ? 'Le modèle a renvoyé un appel de fonction structuré.' : 'Le modèle a répondu en texte, sans appel de fonction (l’agent n’en a pas besoin : il utilise du JSON).' });
      } catch (e) {
        steps.push({ id: 'tools', label: 'Appel d’outils', ok: false, detail: e instanceof Error ? e.message.slice(0, 200) : String(e) });
      }
    }
    return finish(image, tools);
  });

  const byHost = (host: string) => state.get().providers.find((p) => { try { return new URL(p.baseUrl).host === host; } catch { return false; } });
  return {
    visionTarget, textTarget, visionStatus,
    noteVision: (providerId, model, bytes, category) => {
      const p = state.get().providers.find((x) => x.id === providerId);
      if (!p) return;
      state.update((d) => {
        d.dataSent.push({ at: Date.now(), providerId: p.id, providerLabel: p.label, local: p.local, model, categories: [category ?? 'capture d’écran (mode agent)'], approxChars: bytes });
        if (d.dataSent.length > 1000) d.dataSent.splice(0, d.dataSent.length - 1000);
      });
    },
    keyForHost: (host) => {
      const p = byHost(host);
      return p && p.enabled ? keyOf(p) : null;
    },
    noteSent: (host, category, approx) => {
      const p = byHost(host);
      if (!p) return;
      state.update((d) => {
        d.dataSent.push({ at: Date.now(), providerId: p.id, providerLabel: p.label, local: p.local, model: 'transcription', categories: [category], approxChars: approx });
      });
    },
  };
}

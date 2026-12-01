import type { ModelInfo, ProviderConfig, TaskKind, TaskRouting } from '../../../shared/types';






const PATTERNS: Record<TaskKind, { prefer: RegExp[]; avoid: RegExp[] }> = {
  code: { prefer: [/coder|codestral|code/i, /deepseek-(chat|v)/i, /sonnet|gpt-4|gpt-5/i], avoid: [/embed|whisper|tts|image/i] },
  reasoning: { prefer: [/opus|reason|\br1\b|\bo[134]\b|gpt-5|pro\b/i, /sonnet/i], avoid: [/embed|whisper|tts|image|mini|haiku|flash|small|lite/i] },
  conversation: { prefer: [/haiku|mini|flash|small|lite|8b|instant/i], avoid: [/embed|whisper|tts|image/i] },
  documents: { prefer: [/sonnet|gemini.*(pro|flash)|gpt-4|gpt-5|large/i], avoid: [/embed|whisper|tts|image/i] },
  system: { prefer: [/haiku|mini|flash|small|lite|instant|8b/i], avoid: [/embed|whisper|tts|image/i] },
};


export function versionOf(id: string): number[] {
  const m = /(\d+(?:\.\d+)*)/.exec(id);
  return m ? m[1]!.split('.').map(Number) : [];
}
function newestFirst(a: ModelInfo, b: ModelInfo): number {
  const va = versionOf(a.id);
  const vb = versionOf(b.id);
  for (let i = 0; i < Math.max(va.length, vb.length); i++) {
    const d = (vb[i] ?? 0) - (va[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export interface Resolution {
  providerId: string;
  modelId: string;
  reason: string;
}

export function resolveModel(
  task: TaskKind,
  routing: TaskRouting,
  providers: ProviderConfig[],
  models: ModelInfo[],
): Resolution | null {
  const enabled = new Set(providers.filter((p) => p.enabled).map((p) => p.id));
  const usable = models.filter((m) => enabled.has(m.providerId));

  const override = routing.overrides[task];
  if (override) {
    const [providerId, modelId] = override.split('::');
    if (providerId && modelId && enabled.has(providerId)) {
      return { providerId, modelId, reason: 'choix manuel pour cette tâche' };
    }
  }

  
  if (!routing.autoSelect) {
    for (const p of providers) {
      if (p.enabled && p.defaultModel) return { providerId: p.id, modelId: p.defaultModel, reason: 'modèle par défaut du fournisseur' };
    }
    return null;
  }

  const { prefer, avoid } = PATTERNS[task];
  const candidates = usable.filter((m) => !avoid.some((r) => r.test(m.id)));
  for (const re of prefer) {
    
    const hit = candidates.filter((m) => re.test(m.id)).sort(newestFirst)[0];
    if (hit) return { providerId: hit.providerId, modelId: hit.id, reason: `sélection automatique (${task})` };
  }
  // Repli : un modèle par défaut défini, sinon le premier modèle utilisable.
  for (const p of providers) {
    if (p.enabled && p.defaultModel) return { providerId: p.id, modelId: p.defaultModel, reason: 'repli : modèle par défaut' };
  }
  const first = candidates[0];
  return first ? { providerId: first.providerId, modelId: first.id, reason: 'repli : premier modèle disponible' } : null;
}

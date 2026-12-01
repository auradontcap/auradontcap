import { useState } from 'react';
import type { ModelInfo, ProviderConfig } from '../../shared/types';
import { call } from '../api';
import { useCall } from '../hooks';

const CHOICES: { id: string; name: string; hint: string }[] = [
  { id: 'groq', name: 'Groq (recommandé)', hint: 'Gratuit, très rapide, tourne dans le cloud : aucune charge sur ton PC ni ta carte graphique.' },
  { id: 'mistral', name: 'Mistral', hint: 'Offre gratuite, français très correct.' },
  { id: 'openrouter', name: 'OpenRouter', hint: 'Accès à de nombreux modèles, dont des gratuits.' },
  { id: 'deepseek', name: 'DeepSeek', hint: 'Très bon marché, payant (crédit à l’avance).' },
  { id: 'gemini', name: 'Google Gemini', hint: 'Gratuit mais souvent saturé (erreur 503).' },
];


export const usable = (p: ProviderConfig): boolean => p.enabled && (p.local || !!p.activeKeyId);


export function AiSetup({ onDone }: { onDone?: () => void }) {
  const presets = useCall<{ presetId: string; label: string; protocol: string; baseUrl: string; local: boolean; params: { temperature: number; maxTokens: number } }[]>('ai:providers:presets');
  const providers = useCall<ProviderConfig[]>('ai:providers:list');
  const [pick, setPick] = useState('groq');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const choice = CHOICES.find((c) => c.id === pick)!;

  const activate = async () => {
    const pr = presets.data?.find((x) => x.presetId === pick);
    if (!pr) return;
    setBusy(true);
    setMsg({ ok: true, t: 'Enregistrement de la clé…' });
    try {
      const existing = providers.data?.find((p) => p.baseUrl === pr.baseUrl);
      const prov = existing
        ? existing
        : await call<ProviderConfig>('ai:providers:save', { label: pr.label, protocol: pr.protocol, baseUrl: pr.baseUrl, enabled: true, local: false, defaultModel: null, params: pr.params });
      await call('ai:providers:addKey', { providerId: prov.id, label: 'Ma clé', secret: key.trim() });
      setMsg({ ok: true, t: 'Vérification de la clé et recherche des modèles…' });
      const t = await call<{ ok: boolean; models?: number; error?: string }>('ai:providers:test', { id: prov.id });
      if (!t.ok) throw new Error(`Clé refusée ou fournisseur injoignable : ${t.error}`);
      const models = await call<ModelInfo[]>('ai:models:list', { refresh: true });
      const best = await call<string | null>('ai:providers:pickModel', { presetId: pick, ids: models.filter((m) => m.providerId === prov.id).map((m) => m.id) });
      if (!best) throw new Error('Aucun modèle de discussion disponible avec cette clé.');
      await call('ai:providers:save', { id: prov.id, label: prov.label, protocol: prov.protocol, baseUrl: prov.baseUrl, enabled: true, local: false, defaultModel: best, params: prov.params });
      setMsg({ ok: true, t: `Test de ${best}…` });
      const r = await call<{ ok: boolean; reply?: string; error?: string; ms: number }>('ai:providers:probe', { id: prov.id, modelId: best });
      if (!r.ok) throw new Error(`${best} : ${r.error}`);
      setMsg({ ok: true, t: `✓ ${pr.label} est prêt : ${best} a répondu en ${(r.ms / 1000).toFixed(1)} s.` });
      setKey('');
      providers.reload();
      onDone?.();
    } catch (e) {
      setMsg({ ok: false, t: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack" role="form" aria-label="Configurer mon IA">
      <div className="label">1. Choisis un fournisseur d’IA</div>
      <select value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Fournisseur">
        {CHOICES.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
      <div className="label">{choice.hint}</div>
      <div className="label">2. Crée ta clé API (gratuit) puis colle-la ici</div>
      <div className="row">
        <button className="btn ghost" onClick={() => void call('ai:providers:keyPage', { presetId: pick }).catch(() => undefined)}>Ouvrir la page des clés</button>
        <input type="password" autoComplete="off" placeholder="Colle ta clé API ici" value={key} onChange={(e) => setKey(e.target.value)} aria-label="Clé API" style={{ flex: 1, minWidth: 160 }} />
      </div>
      <button className="btn wide" disabled={busy || key.trim().length < 8} onClick={() => void activate()}>{busy ? 'Configuration…' : 'Activer cette IA'}</button>
      {msg && <div className={msg.ok ? 'label' : 'err'} role="status" style={{ whiteSpace: 'pre-wrap' }}>{msg.ok ? '' : '⚠ '}{msg.t}</div>}
      <div className="label">Ta clé est chiffrée sur ce PC (coffre Windows) et envoyée uniquement à ce fournisseur. Tes messages aussi : la liste de ce qui part est dans Confidentialité.</div>
    </div>
  );
}

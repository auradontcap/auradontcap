import { useState } from 'react';
import type { ModelInfo, ProviderConfig, TaskKind, TaskRouting } from '../../shared/types';
import { call } from '../api';
import { Badge, Card, ErrorNote, PageHead, when } from '../components/ui';
import { useCall } from '../hooks';
import { VisionCard } from '../components/VisionCard';

type Preset = Omit<ProviderConfig, 'id' | 'keys' | 'activeKeyId' | 'lastError' | 'enabled'> & { presetId: string };

const TASKS: { id: TaskKind; label: string }[] = [
  { id: 'conversation', label: 'Conversation' },
  { id: 'code', label: 'Programmation' },
  { id: 'reasoning', label: 'Raisonnement' },
  { id: 'documents', label: 'Analyse de documents' },
  { id: 'system', label: 'Commandes système' },
];

function ProviderCard({ p, models, onChange }: { p: ProviderConfig; models: ModelInfo[]; onChange: () => void }) {
  const [keyLabel, setKeyLabel] = useState('');
  const [secret, setSecret] = useState('');
  const [result, setResult] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const mine = models.filter((m) => m.providerId === p.id);

  const run = async (fn: () => Promise<unknown>) => {
    setErr(null);
    try {
      await fn();
      onChange();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };
  const save = (patch: Partial<ProviderConfig>) =>
    run(() => call('ai:providers:save', { id: p.id, label: p.label, protocol: p.protocol, baseUrl: p.baseUrl, enabled: p.enabled, local: p.local, defaultModel: p.defaultModel, params: p.params, ...patch }));

  return (
    <Card
      title={p.label}
      right={
        <div className="row">
          <Badge kind={p.local ? 'ok' : 'partial'}>{p.local ? 'local' : 'cloud'}</Badge>
          <label className="row label"><input type="checkbox" checked={p.enabled} onChange={(e) => void save({ enabled: e.target.checked })} />actif</label>
        </div>
      }
    >
      <div className="stack">
        <div className="label mono">{p.baseUrl}</div>
        <div className="row">
          <button className="btn ghost" onClick={() => void run(async () => {
            const r = await call<{ ok: boolean; models?: number; ms?: number; error?: string }>('ai:providers:test', { id: p.id });
            setResult(r.ok ? `Connexion réussie : ${r.models} modèle(s), ${r.ms} ms` : `Échec : ${r.error}`);
          })}>Tester la connexion</button>
          <button className="btn ghost" disabled={!p.defaultModel && mine.length === 0} title="Envoie un court message fixe au modèle par défaut (ou au premier) et affiche sa réponse" onClick={() => void run(async () => {
            const model = p.defaultModel ?? mine[0]?.id;
            if (!model) return;
            setResult(`Test de ${model}…`);
            const r = await call<{ ok: boolean; reply?: string; error?: string; ms: number }>('ai:providers:probe', { id: p.id, modelId: model });
            setResult(r.ok ? `${model} répond en ${(r.ms / 1000).toFixed(1)} s : « ${r.reply || '(réponse vide)'} »` : `${model} : ${r.error}`);
          })}>Tester une réponse</button>
          <select value={p.defaultModel ?? ''} onChange={(e) => void save({ defaultModel: e.target.value || null })} aria-label="Modèle par défaut">
            <option value="">Modèle par défaut : aucun</option>
            {p.defaultModel && !mine.some((m) => m.id === p.defaultModel) && <option value={p.defaultModel}>{p.defaultModel}</option>}
            {mine.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
          <button className="btn danger" onClick={() => { if (window.confirm(`Supprimer « ${p.label} » et ses clés ?`)) void run(() => call('ai:providers:remove', { id: p.id })); }}>Supprimer</button>
        </div>
        {result && <div className="label">{result}</div>}
        <div className="row">
          <label className="label">Température
            <input type="number" step="0.1" min={0} max={2} value={p.params.temperature} style={{ width: 70, marginLeft: 6 }}
              onChange={(e) => void save({ params: { ...p.params, temperature: Number(e.target.value) } })} />
          </label>
          <label className="label">Tokens max
            <input type="number" min={16} value={p.params.maxTokens} style={{ width: 90, marginLeft: 6 }}
              onChange={(e) => void save({ params: { ...p.params, maxTokens: Number(e.target.value) } })} />
          </label>
          <span className="label">{mine.length} modèle(s) chargé(s)</span>
        </div>

        {!p.local && (
          <div>
            <div className="label" style={{ marginBottom: 6 }}>Clés API (chiffrées par Windows, jamais affichées)</div>
            {p.keys.map((k) => (
              <div key={k.id} className="spread" style={{ marginBottom: 4 }}>
                <span>{k.label} {p.activeKeyId === k.id && <Badge kind="ok">active</Badge>}</span>
                <span className="row">
                  {p.activeKeyId !== k.id && <button className="btn ghost" onClick={() => void run(() => call('ai:providers:setActiveKey', { providerId: p.id, keyId: k.id }))}>Activer</button>}
                  <button className="btn ghost" onClick={() => void run(() => call('ai:providers:removeKey', { providerId: p.id, keyId: k.id }))}>Retirer</button>
                </span>
              </div>
            ))}
            <div className="row">
              <input placeholder="Nom de la clé" value={keyLabel} onChange={(e) => setKeyLabel(e.target.value)} style={{ width: 150 }} />
              <input type="password" autoComplete="off" placeholder="Clé API" value={secret} onChange={(e) => setSecret(e.target.value)} style={{ flex: 1, minWidth: 160 }} />
              <button className="btn" disabled={!keyLabel || secret.length < 4} onClick={() => void run(async () => {
                await call('ai:providers:addKey', { providerId: p.id, label: keyLabel, secret });
                setKeyLabel('');
                setSecret('');
              })}>Ajouter</button>
            </div>
          </div>
        )}
        {p.lastError && <p className="err">Dernière erreur ({when(p.lastError.at)}) : {p.lastError.message}</p>}
        <ErrorNote error={err} />
      </div>
    </Card>
  );
}

export function Models() {
  const providers = useCall<ProviderConfig[]>('ai:providers:list');
  const presets = useCall<Preset[]>('ai:providers:presets');
  const models = useCall<ModelInfo[]>('ai:models:list', { refresh: false }, [providers.data?.map((p) => `${p.id}${p.enabled}${p.activeKeyId}`).join()]);
  const routing = useCall<TaskRouting>('ai:routing:get');
  const [pick, setPick] = useState('');
  const [err, setErr] = useState<string | null>(null);

  const reloadAll = () => {
    providers.reload();
    models.reload();
  };

  async function addPreset() {
    const pr = presets.data?.find((x) => x.presetId === pick);
    if (!pr) return;
    setErr(null);
    try {
      await call('ai:providers:save', { label: pr.label, protocol: pr.protocol, baseUrl: pr.baseUrl, enabled: true, local: pr.local, defaultModel: null, params: pr.params });
      reloadAll();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  async function setRouting(next: TaskRouting) {
    try {
      await call('ai:routing:set', next);
      routing.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  const r = routing.data;
  return (
    <>
      <PageHead title="Modèles IA" sub="Ajoutez vos fournisseurs, testez-les, puis choisissez un modèle par tâche ou laissez AURADONTCAP choisir." />
      <div className="row" style={{ marginBottom: 16 }}>
        <select value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Fournisseur à ajouter">
          <option value="">Ajouter un fournisseur…</option>
          {presets.data?.map((p) => <option key={p.presetId} value={p.presetId}>{p.label}</option>)}
        </select>
        <button className="btn" disabled={!pick} onClick={() => void addPreset()}>Ajouter</button>
        <button className="btn ghost" onClick={() => void call('ai:models:list', { refresh: true }).then(() => models.reload())}>Actualiser les modèles</button>
      </div>
      <ErrorNote error={err ?? providers.error} />

      <div className="grid g2">
        {providers.data?.map((p) => <ProviderCard key={p.id} p={p} models={models.data ?? []} onChange={reloadAll} />)}
      </div>
      {providers.data?.length === 0 && <div className="note">Aucun fournisseur. Pour un essai gratuit et privé, installez Ollama ou LM Studio et ajoutez-le ici : aucune clé nécessaire et rien ne quitte votre PC.</div>}

      {providers.data && providers.data.length > 0 && <div style={{ marginTop: 20 }}><VisionCard providers={providers.data} /></div>}

      {r && (
        <div style={{ marginTop: 20 }}>
          <Card title="Modèle par tâche">
            <label className="row" style={{ marginBottom: 10 }}>
              <input type="checkbox" checked={r.autoSelect} onChange={(e) => void setRouting({ ...r, autoSelect: e.target.checked })} />
              Sélection automatique du modèle le plus adapté (d’après le nom des modèles disponibles)
            </label>
            <table>
              <tbody>
                {TASKS.map((t) => (
                  <tr key={t.id}>
                    <td>{t.label}</td>
                    <td>
                      <select
                        value={r.overrides[t.id] ?? ''}
                        onChange={(e) => {
                          const overrides = { ...r.overrides };
                          if (e.target.value) overrides[t.id] = e.target.value;
                          else delete overrides[t.id];
                          void setRouting({ ...r, overrides });
                        }}
                      >
                        <option value="">Automatique</option>
                        {models.data?.map((m) => <option key={`${m.providerId}::${m.id}`} value={`${m.providerId}::${m.id}`}>{providers.data?.find((p) => p.id === m.providerId)?.label} — {m.label}</option>)}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="label">Les coûts estimés et quotas ne sont pas affichés : la plupart des fournisseurs ne les exposent pas via leur API de modèles. Ils seront ajoutés pour ceux qui le permettent.</p>
          </Card>
        </div>
      )}
    </>
  );
}

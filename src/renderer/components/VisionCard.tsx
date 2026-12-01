import { useState } from 'react';
import { CAP_KEYS, CAP_LABEL, type CapSource, type ModelCaps } from '../../shared/capabilities';
import type { ProviderConfig } from '../../shared/types';
import { call } from '../api';
import { Badge, Card, ErrorNote } from './ui';
import { useCall } from '../hooks';

interface Row { providerId: string; modelId: string; caps: ModelCaps; source: Record<keyof ModelCaps, CapSource>; note: string; tested: { at: number; cause: string; detail: string } | null }
interface Step { id: string; label: string; ok: boolean | null; detail: string }
interface TestResult { ok: boolean; cause: string; message: string; steps: Step[]; ms: number }
interface Status { available: boolean; model: string | null; provider: string | null; source: string | null; reason: string }

const SRC: Record<CapSource, string> = { tested: 'testé', declared: 'réglé par toi', catalog: 'catalogue (à confirmer)', inferred: 'déduit du nom', unknown: 'inconnu' };


export function VisionCard({ providers }: { providers: ProviderConfig[] }) {
  const rows = useCall<Row[]>('ai:caps:list', undefined, [providers.map((p) => `${p.id}${p.enabled}${p.activeKeyId}`).join()]);
  const status = useCall<Status>('ai:vision:status', undefined, [rows.data?.length]);
  const [sel, setSel] = useState('');
  const [res, setRes] = useState<TestResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const row = rows.data?.find((r) => `${r.providerId}::${r.modelId}` === sel);
  const provLabel = (id: string) => providers.find((p) => p.id === id)?.label ?? id;

  const act = async (fn: () => Promise<unknown>) => {
    setErr(null);
    try { await fn(); rows.reload(); status.reload(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  };
  const test = async () => {
    if (!row) return;
    setBusy(true);
    setRes(null);
    await act(async () => setRes(await call<TestResult>('ai:vision:test', { providerId: row.providerId, modelId: row.modelId })));
    setBusy(false);
  };
  const s = status.data;
  return (
    <Card title="Vision du mode agent (modèle qui lit les images)">
      <div className="stack">
        <div className="label">
          {s?.available
            ? <><Badge kind="ok">disponible</Badge> {s.provider} · {s.model} ({s.source})</>
            : <><Badge kind="partial">indisponible</Badge> {s?.reason ?? '…'} Les actions texte et les automatisations locales restent utilisables.</>}
        </div>
        <div className="row">
          <select value={sel} onChange={(e) => { setSel(e.target.value); setRes(null); }} aria-label="Modèle à configurer" style={{ minWidth: 280 }}>
            <option value="">Choisir un modèle…</option>
            {rows.data?.map((r) => <option key={`${r.providerId}::${r.modelId}`} value={`${r.providerId}::${r.modelId}`}>{provLabel(r.providerId)} — {r.modelId}{r.caps.imageIn ? ' · image' : ''}</option>)}
          </select>
          <button className="btn" disabled={!row || busy} onClick={() => void test()}>{busy ? 'Test en cours…' : 'Tester la vision (vraie image)'}</button>
          <button className="btn ghost" disabled={!row} onClick={() => void act(() => call('ai:vision:set', { providerId: row!.providerId, modelId: row!.modelId }))}>Utiliser pour le mode agent</button>
          <button className="btn ghost" onClick={() => void act(() => call('ai:vision:set', null))}>Automatique</button>
        </div>
        {row && (
          <div className="stack">
            <div className="label">Capacités de <span className="mono">{row.modelId}</span>{row.note ? ` — ${row.note}` : ''}. Chaque case est indépendante ; un nom inconnu n’est jamais considéré comme incapable.</div>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              {CAP_KEYS.map((k) => (
                <label key={k} className="chk" title={`Source : ${SRC[row.source[k]]}`}>
                  <input type="checkbox" checked={row.caps[k]} onChange={(e) => void act(() => call('ai:caps:set', { providerId: row.providerId, modelId: row.modelId, caps: { [k]: e.target.checked, ...(k === 'imageIn' ? { vision: e.target.checked } : {}) } }))} />
                  {CAP_LABEL[k]} <span className="label">({SRC[row.source[k]]})</span>
                </label>
              ))}
            </div>
            {row.tested && !res && <div className="label">Dernier test : {row.tested.detail}</div>}
          </div>
        )}
        {res && (
          <div className="stack" role="status">
            <div><Badge kind={res.ok ? 'ok' : 'partial'}>{res.ok ? 'réussi' : 'échec'}</Badge> {res.message} <span className="label">({(res.ms / 1000).toFixed(1)} s)</span></div>
            {res.steps.map((st) => <div key={st.id} className="label">{st.ok ? '✓' : '✗'} <b>{st.label}</b> — {st.detail}</div>)}
          </div>
        )}
        <p className="label">Le test envoie une image unie générée par l’application (aucune donnée personnelle) et vérifie que la couleur est bien décrite ; il est consigné dans « ce qui est envoyé ».</p>
        <ErrorNote error={err} />
      </div>
    </Card>
  );
}

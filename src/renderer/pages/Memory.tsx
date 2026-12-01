import { useState } from 'react';
import type { MemoryItem, MemoryKind } from '../../shared/types';
import { call } from '../api';
import { Card, ErrorNote, PageHead } from '../components/ui';
import { useCall } from '../hooks';

const KINDS: { id: MemoryKind; label: string; hint: string }[] = [
  { id: 'instruction', label: 'Instructions personnelles', hint: 'Ce que l’IA doit toujours respecter. Ex. « Réponds en français, de façon concise. »' },
  { id: 'preference', label: 'Préférences', hint: 'Tes goûts et habitudes de travail. Ex. « Je préfère TypeScript à JavaScript. »' },
  { id: 'info', label: 'Informations', hint: 'Ce que l’IA doit savoir sur toi. Ex. « Je développe des bots Discord. »' },
  { id: 'project', label: 'Contexte de projets', hint: 'Ex. « Projet AURADONTCAP : application Electron pour Windows 11. »' },
];

export function Memory() {
  const items = useCall<MemoryItem[]>('mem:list');
  const [kind, setKind] = useState<MemoryKind>('instruction');
  const [text, setText] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [err, setErr] = useState<string | null>(null);

  const run = async (fn: () => Promise<unknown>) => {
    setErr(null);
    try {
      await fn();
      items.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };
  const save = (i: Partial<MemoryItem> & Pick<MemoryItem, 'kind' | 'text' | 'enabled'>) => call('mem:save', { id: i.id, kind: i.kind, text: i.text, enabled: i.enabled });
  const active = items.data?.filter((i) => i.enabled).length ?? 0;
  const hint = KINDS.find((k) => k.id === kind)?.hint;

  return (
    <>
      <PageHead title="Mémoire" sub="Ce que l’IA doit savoir de toi. Tout est écrit par toi : rien n’est mémorisé automatiquement, et tu peux tout modifier ou supprimer." />
      <Card title="Ajouter">
        <div className="stack">
          <div className="row">
            <select value={kind} onChange={(e) => setKind(e.target.value as MemoryKind)} aria-label="Type d’élément">
              {KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
            </select>
            <span className="label">{hint}</span>
          </div>
          <textarea rows={2} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} placeholder="Écris une information courte et précise…" aria-label="Texte" />
          <div className="spread">
            <span className="label">{text.length}/1000</span>
            <button className="btn" disabled={!text.trim()} onClick={() => void run(async () => { await save({ kind, text, enabled: true }); setText(''); })}>Ajouter à la mémoire</button>
          </div>
        </div>
      </Card>
      <ErrorNote error={err ?? items.error} />

      {KINDS.map((k) => {
        const list = items.data?.filter((i) => i.kind === k.id) ?? [];
        return (
          <div key={k.id} style={{ marginTop: 16 }}>
            <Card title={`${k.label} (${list.length})`}>
              {list.length === 0 && <span className="label">Aucun élément.</span>}
              <div className="stack">
                {list.map((i) => (
                  <div key={i.id} className="spread" style={{ alignItems: 'flex-start', opacity: i.enabled ? 1 : 0.55 }}>
                    <label className="row" style={{ flex: 1, alignItems: 'flex-start', flexWrap: 'nowrap' }}>
                      <input type="checkbox" checked={i.enabled} title="Actif : envoyé à l’IA si « Utiliser ma mémoire » est coché" onChange={(e) => void run(() => save({ ...i, enabled: e.target.checked }))} style={{ marginTop: 3 }} />
                      {editing === i.id ? (
                        <textarea rows={2} maxLength={1000} value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Modifier" autoFocus />
                      ) : (
                        <span style={{ whiteSpace: 'pre-wrap' }}>{i.text}</span>
                      )}
                    </label>
                    <div className="row" style={{ flexWrap: 'nowrap' }}>
                      {editing === i.id ? (
                        <>
                          <button className="btn" disabled={!draft.trim()} onClick={() => void run(async () => { await save({ ...i, text: draft }); setEditing(null); })}>OK</button>
                          <button className="btn ghost" onClick={() => setEditing(null)}>Annuler</button>
                        </>
                      ) : (
                        <>
                          <button className="btn ghost" onClick={() => { setEditing(i.id); setDraft(i.text); }}>Modifier</button>
                          <button className="btn ghost" onClick={() => { if (window.confirm('Supprimer cet élément ?')) void run(() => call('mem:delete', { id: i.id })); }}>Supprimer</button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          </div>
        );
      })}
      <p className="note" style={{ marginTop: 16 }}>
        {active} élément(s) actif(s). Ils ne sont envoyés à un fournisseur que si « Utiliser ma mémoire » est coché dans le chat. Avec un fournisseur cloud (OpenAI, Anthropic, Gemini…), ils quittent ton PC pour ce fournisseur : l’envoi est consigné dans Confidentialité. Avec Ollama ou LM Studio, ils restent sur ton PC. Évite d’y mettre des mots de passe ou des clés.
      </p>
    </>
  );
}

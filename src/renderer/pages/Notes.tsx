import { useMemo, useState } from 'react';
import type { Note } from '../../shared/types';
import { call } from '../api';
import { Badge, Card, ErrorNote, PageHead, when } from '../components/ui';
import { useCall } from '../hooks';

const blank = { id: undefined as string | undefined, title: '', body: '', tags: '', pinned: false };

export function Notes() {
  const list = useCall<Note[]>('org:notes:list');
  const [q, setQ] = useState('');
  const [tag, setTag] = useState('');
  const [f, setF] = useState<typeof blank | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const tags = useMemo(() => [...new Set((list.data ?? []).flatMap((n) => n.tags))].sort(), [list.data]);
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (list.data ?? []).filter((n) => (!tag || n.tags.includes(tag)) && (!needle || `${n.title} ${n.body} ${n.tags.join(' ')}`.toLowerCase().includes(needle)));
  }, [list.data, q, tag]);

  const run = async (fn: () => Promise<unknown>) => {
    setErr(null);
    try {
      await fn();
      list.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };
  const save = (n: typeof blank) =>
    run(async () => {
      await call('org:notes:save', { id: n.id, title: n.title, body: n.body, pinned: n.pinned, tags: n.tags.split(',').map((t) => t.trim()).filter(Boolean) });
      setF(null);
    });

  return (
    <>
      <PageHead title="Notes" sub="Notes stockées sur ce PC. Recherche dans le titre, le texte et les étiquettes." />
      <div className="row" style={{ marginBottom: 14 }}>
        <input placeholder="Rechercher…" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 280 }} aria-label="Rechercher" />
        <select value={tag} onChange={(e) => setTag(e.target.value)} aria-label="Étiquette"><option value="">Toutes les étiquettes</option>{tags.map((t) => <option key={t}>{t}</option>)}</select>
        <button className="btn" onClick={() => setF({ ...blank })}>Nouvelle note</button>
        <span className="label">{rows.length}/{list.data?.length ?? 0}</span>
      </div>
      <ErrorNote error={err ?? list.error} />
      {f && (
        <Card title={f.id ? 'Modifier la note' : 'Nouvelle note'}>
          <div className="stack">
            <input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="Titre" maxLength={200} aria-label="Titre" autoFocus />
            <textarea rows={8} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} placeholder="Texte de la note…" aria-label="Texte" />
            <div className="row">
              <input value={f.tags} onChange={(e) => setF({ ...f, tags: e.target.value })} placeholder="étiquettes, séparées par des virgules" style={{ width: 320 }} aria-label="Étiquettes" />
              <label className="chk"><input type="checkbox" checked={f.pinned} onChange={(e) => setF({ ...f, pinned: e.target.checked })} />Épinglée</label>
              <button className="btn" disabled={!f.title.trim()} onClick={() => void save(f)}>Enregistrer</button>
              <button className="btn ghost" onClick={() => setF(null)}>Annuler</button>
            </div>
          </div>
        </Card>
      )}
      {list.data?.length === 0 && !f && <div className="note">Aucune note. Clique sur « Nouvelle note ».</div>}
      <div className="stack" style={{ marginTop: 14 }}>
        {rows.map((n) => (
          <Card key={n.id}>
            <div className="spread" style={{ alignItems: 'flex-start' }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="row"><b>{n.pinned ? '📌 ' : ''}{n.title}</b>{n.tags.map((t) => <Badge key={t} kind="unknown">{t}</Badge>)}</div>
                <div className="label" style={{ margin: '3px 0' }}>Modifiée le {when(n.updatedAt)}</div>
                <div style={{ whiteSpace: 'pre-wrap' }}>{n.body.length > 600 ? n.body.slice(0, 600) + '…' : n.body}</div>
              </div>
              <div className="row" style={{ flexWrap: 'nowrap' }}>
                <button className="btn ghost" onClick={() => setF({ id: n.id, title: n.title, body: n.body, tags: n.tags.join(', '), pinned: n.pinned })}>Modifier</button>
                <button className="btn ghost" onClick={() => void run(() => call('org:notes:save', { id: n.id, title: n.title, body: n.body, tags: n.tags, pinned: !n.pinned }))}>{n.pinned ? 'Désépingler' : 'Épingler'}</button>
                <button className="btn ghost" onClick={() => { if (window.confirm(`Supprimer « ${n.title} » ?`)) void run(() => call('org:notes:delete', { id: n.id })); }}>Supprimer</button>
              </div>
            </div>
          </Card>
        ))}
      </div>
    </>
  );
}

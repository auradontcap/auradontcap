import { useMemo, useState } from 'react';
import type { ConversationSummary } from '../../shared/types';
import { call } from '../api';
import { useChat } from '../chat';
import { Icon } from '../components/Icon';
import { Badge, Card, ErrorNote, PageHead, when } from '../components/ui';
import { useCall } from '../hooks';

export function Conversations({ go }: { go: (page: string) => void }) {
  const chat = useChat();
  const list = useCall<ConversationSummary[]>('conv:list');
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [err, setErr] = useState<string | null>(null);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (list.data ?? []).filter((c) => !needle || `${c.title} ${c.preview}`.toLowerCase().includes(needle));
  }, [list.data, q]);

  const run = async (fn: () => Promise<unknown>) => {
    setErr(null);
    try {
      await fn();
      list.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <>
      <PageHead title="Conversations" sub="Tes échanges avec l’IA, enregistrés uniquement sur ce PC. Tu peux les rouvrir, les renommer ou les supprimer." />
      <div className="row" style={{ marginBottom: 14 }}>
        <input placeholder="Rechercher dans les titres et aperçus…" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 340 }} aria-label="Rechercher" />
        <button className="btn ghost" onClick={() => { chat.newChat(); go('assistant'); }}><Icon name="chat" size={14} /> Nouvelle conversation</button>
        <button className="btn ghost" disabled={!list.data?.length} onClick={() => void run(async () => {
          const n = await call<number>('conv:clear');
          if (n > 0) chat.newChat();
        })}><Icon name="trash" size={14} /> Tout supprimer…</button>
        <span className="label">{list.data?.length ?? 0} conversation(s)</span>
      </div>
      <ErrorNote error={err ?? list.error} />
      {list.data?.length === 0 && <div className="note">Aucune conversation enregistrée. Pose une question depuis l’Accueil ou l’Assistant IA : elle apparaîtra ici automatiquement.</div>}
      <div className="stack">
        {rows.map((c) => (
          <Card key={c.id}>
            <div className="spread">
              <div style={{ minWidth: 0, flex: 1 }}>
                {editing === c.id ? (
                  <div className="row">
                    <input value={title} onChange={(e) => setTitle(e.target.value)} style={{ width: 320 }} aria-label="Nouveau titre" autoFocus
                      onKeyDown={(e) => { if (e.key === 'Enter') void run(async () => { await call('conv:rename', { id: c.id, title }); setEditing(null); }); if (e.key === 'Escape') setEditing(null); }} />
                    <button className="btn" disabled={!title.trim()} onClick={() => void run(async () => { await call('conv:rename', { id: c.id, title }); setEditing(null); })}>OK</button>
                    <button className="btn ghost" onClick={() => setEditing(null)}>Annuler</button>
                  </div>
                ) : (
                  <div className="row"><b>{c.title}</b>{chat.convId === c.id && <Badge kind="ok">en cours</Badge>}</div>
                )}
                <div className="label" style={{ margin: '3px 0' }}>{when(c.updatedAt)} · {c.count} message(s)</div>
                <div className="trunc label" style={{ maxWidth: 760 }}>{c.preview}</div>
              </div>
              <div className="row">
                <button className="btn" onClick={() => void run(async () => { await chat.open(c.id); go('assistant'); })}>Ouvrir</button>
                <button className="btn ghost" onClick={() => { setEditing(c.id); setTitle(c.title); }}>Renommer</button>
                <button className="btn ghost" onClick={() => { if (window.confirm(`Supprimer « ${c.title} » ?`)) void run(async () => { if (chat.convId === c.id) chat.newChat(); await call('conv:delete', { id: c.id }); }); }}>Supprimer</button>
              </div>
            </div>
          </Card>
        ))}
      </div>
    </>
  );
}

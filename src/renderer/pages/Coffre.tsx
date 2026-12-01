import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { call } from '../api';
import { Graph3D, type GEdge, type GNode } from '../components/Graph3D';
import { Icon } from '../components/Icon';
import { useChat } from '../chat';
import { renderMarkdown } from '../markdown';
import { useCall } from '../hooks';

interface Meta { path: string; title: string; tags: string[]; mtime: number }
interface Links { backlinks: { path: string; title: string }[]; outgoing: { target: string; path: string | null }[]; tags: string[] }
interface Graph { nodes: GNode[]; edges: GEdge[]; unresolved: number; truncated: boolean }
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function Coffre() {
  const cfg = useCall<{ dir: string; exists: boolean }>('kb:get');
  const chat = useChat();
  const [tag, setTag] = useState<string | null>(null);
  const [ai, setAi] = useState<null | 'summary' | 'links' | 'ask'>(null);
  const [aiQ, setAiQ] = useState('');
  const [tab, setTab] = useState<'notes' | 'graph'>('notes');
  const [notes, setNotes] = useState<Meta[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [graph, setGraph] = useState<Graph | null>(null);
  const [cur, setCur] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [mode, setMode] = useState<'edit' | 'view'>('edit');
  const [saved, setSaved] = useState(true);
  const [links, setLinks] = useState<Links | null>(null);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<{ path: string; title: string; line: string }[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirty = useRef(false);
  const ready = cfg.data?.exists === true;

  const refresh = useCallback(async () => {
    if (!ready) return;
    try {
      const l = await call<{ notes: Meta[]; truncated: boolean }>('kb:list');
      setNotes(l.notes);
      setTruncated(l.truncated);
      setGraph(await call<Graph>('kb:graph'));
    } catch (e) {
      setErr(errMsg(e));
    }
  }, [ready]);
  useEffect(() => void refresh(), [refresh]);
  
  useEffect(() => {
    if (!ready) return;
    try {
      const p = sessionStorage.getItem('kbOpen');
      if (p) {
        sessionStorage.removeItem('kbOpen');
        void open(p);
      }
    } catch {
      
    }
    
  }, [ready]);

  const flush = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (cur && dirty.current) {
      dirty.current = false;
      await call('kb:write', { path: cur, content: text });
      setSaved(true);
    }
  }, [cur, text]);

  const open = async (path: string) => {
    try {
      await flush();
      const c = await call<string>('kb:read', { path });
      setCur(path); setText(c); setSaved(true); dirty.current = false; setErr(null);
      setLinks(await call<Links>('kb:links', { path }));
      setTab('notes');
    } catch (e) {
      setErr(errMsg(e));
    }
  };
  const edit = (v: string) => {
    setText(v); setSaved(false); dirty.current = true;
    if (timer.current) clearTimeout(timer.current);
    const path = cur;
    timer.current = setTimeout(() => {
      if (!path) return;
      dirty.current = false;
      call('kb:write', { path, content: v }).then(() => { setSaved(true); void refresh(); if (path === cur) void call<Links>('kb:links', { path }).then(setLinks); }).catch((e) => setErr(errMsg(e)));
    }, 900);
  };
  const create = async (name: string) => {
    const clean = name.trim().replace(/\\/g, '/').replace(/\.md$/i, '');
    if (!clean) return;
    try {
      const p = await call<string>('kb:create', { path: `${clean}.md` });
      setNewName('');
      await refresh();
      await open(p);
    } catch (e) {
      setErr(errMsg(e));
    }
  };
  const remove = async () => {
    if (!cur) return;
    try {
      if (await call<boolean>('kb:delete', { path: cur })) { dirty.current = false; setCur(null); setText(''); setLinks(null); await refresh(); }
    } catch (e) {
      setErr(errMsg(e));
    }
  };
  const choose = async () => {
    try {
      const p = await call<string | null>('sec:pickPath', { kind: 'folder' });
      if (p) { await call('kb:set', { dir: p }); cfg.reload(); setCur(null); }
    } catch (e) {
      setErr(errMsg(e));
    }
  };
  useEffect(() => {
    if (!q.trim()) return setHits(null);
    const t = setTimeout(() => void call<typeof hits>('kb:search', { q: q.trim() }).then(setHits).catch((e) => setErr(errMsg(e))), 250);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => () => { if (dirty.current) void flush(); }, [flush]);

  const html = useMemo(() => renderMarkdown(text), [text]);
  const onPreviewClick = (e: React.MouseEvent) => {
    const t = (e.target as HTMLElement).closest('a.wl') as HTMLElement | null;
    if (!t) return;
    const target = t.dataset.t ?? '';
    const hit = links?.outgoing.find((o) => o.target === target)?.path;
    if (hit) void open(hit);
    else void create(target);
  };

  if (!cfg.data) return <p className="label">Chargement…</p>;
  if (!ready) {
    return (
      <div style={{ maxWidth: 640 }}>
        <h1>Coffre de notes</h1>
        <p className="sub">Tes notes sont de simples fichiers Markdown (.md) dans un dossier que tu choisis : lisibles partout, compatibles Obsidian. Tu peux ouvrir un coffre Obsidian existant tel quel.</p>
        <section className="card stack">
          <div className="label">Liens <span className="mono">[[note]]</span>, rétroliens, étiquettes <span className="mono">#idée</span>, recherche et graphe 3D. Rien n’est envoyé à une IA sans ton action.</div>
          <button className="btn" onClick={choose}>Choisir le dossier du coffre…</button>
          {err && <p className="err">⚠ {err}</p>}
        </section>
      </div>
    );
  }

  const tagCount = new Map<string, number>();
  for (const n of notes) for (const t of n.tags) tagCount.set(t, (tagCount.get(t) ?? 0) + 1);
  const topTags = [...tagCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14);
  const byTag = tag ? new Set(notes.filter((n) => n.tags.includes(tag)).map((n) => n.path)) : null;
  const list = (hits ?? notes.map((n) => ({ path: n.path, title: n.title, line: '' }))).filter((n) => !byTag || byTag.has(n.path));
  const highlight = byTag ?? (hits ? new Set(hits.map((h) => h.path)) : null);
  const today = () => {
    const d = new Date();
    return `Journal/${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const daily = async () => {
    const p = `${today()}.md`;
    try {
      await call('kb:create', { path: p });
    } catch {
      /* existe déjà : on l'ouvre simplement */
    }
    await refresh();
    await open(p);
  };
  const aiPrompt = (): string => {
    const body = text.slice(0, 12000);
    if (ai === 'summary') return `Résume la note suivante en quelques points clairs, en français.\n\n# ${cur}\n${body}`;
    if (ai === 'links') return `Voici une note de mon coffre et la liste des titres de mes autres notes. Propose jusqu'à 8 liens [[titre]] pertinents à ajouter à la note, avec une courte raison pour chacun. N'invente aucun titre.\n\n# ${cur}\n${body}\n\nTitres existants :\n${notes.filter((n) => n.path !== cur).slice(0, 200).map((n) => `- ${n.title}`).join('\n')}`;
    return `Réponds à ma question en t'appuyant uniquement sur cette note.\n\nQuestion : ${aiQ.trim() || '(écris ta question ci-dessus)'}\n\n# ${cur}\n${body}`;
  };
  const sendAi = () => {
    void chat.send(aiPrompt());
    setAi(null);
    window.dispatchEvent(new CustomEvent('aura:navigate', { detail: 'assistant' }));
  };
  return (
    <div className="kb">
      <div className="kb-top">
        <div className="seg" role="tablist">
          <button role="tab" aria-selected={tab === 'notes'} className={tab === 'notes' ? 'on' : ''} onClick={() => setTab('notes')}>Notes</button>
          <button role="tab" aria-selected={tab === 'graph'} className={tab === 'graph' ? 'on' : ''} onClick={() => { void flush(); setTab('graph'); void refresh(); }}>Graphe 3D</button>
        </div>
        {tab === 'graph' && topTags.length > 0 && (
          <div className="row" style={{ gap: 6 }}>
            {topTags.slice(0, 8).map(([t]) => <button key={t} className={`badge tagbtn ${tag === t ? 'sel' : ''}`} onClick={() => setTag(tag === t ? null : t)}>#{t}</button>)}
          </div>
        )}
        <span className="label mono trunc" title={cfg.data.dir}>{cfg.data.dir}</span>
        <button className="btn ghost" onClick={choose}>Changer de coffre</button>
      </div>
      {err && <p className="err">⚠ {err}</p>}
      {tab === 'graph' ? (
        <section className="card kb-graph">
          {graph && graph.nodes.length > 0 ? <Graph3D nodes={graph.nodes} edges={graph.edges} activeId={cur} highlight={highlight} onOpen={(id) => void open(id)} /> : <div className="label" style={{ padding: 20 }}>Aucune note pour l’instant.</div>}
          {graph && <div className="kb-legend label">{graph.nodes.length} notes · {graph.edges.length} liens{graph.unresolved ? ` · ${graph.unresolved} liens vers des notes inexistantes` : ''}{graph.truncated || truncated ? ' · coffre tronqué à 5 000 notes' : ''}. Glisse pour tourner, molette pour zoomer, clique une note pour l’ouvrir.</div>}
        </section>
      ) : (
        <div className="kb-cols">
          <section className="card kb-list">
            <div className="row" style={{ flexWrap: 'nowrap' }}>
              <input placeholder="Rechercher dans le coffre…" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1, minWidth: 0 }} />
            </div>
            {topTags.length > 0 && (
              <div className="row" style={{ marginTop: 8, gap: 6 }}>
                {topTags.map(([t, c]) => <button key={t} className={`badge tagbtn ${tag === t ? 'sel' : ''}`} onClick={() => setTag(tag === t ? null : t)} title={`${c} note(s)`}>#{t}</button>)}
              </div>
            )}
            <form className="row" style={{ flexWrap: 'nowrap', marginTop: 8 }} onSubmit={(e) => { e.preventDefault(); void create(newName); }}>
              <input placeholder="Nouvelle note (dossier/nom)" value={newName} onChange={(e) => setNewName(e.target.value)} style={{ flex: 1, minWidth: 0 }} />
              <button className="btn" aria-label="Créer la note" disabled={!newName.trim()}><Icon name="plus" size={15} /></button>
            </form>
            <button className="btn ghost wide" style={{ marginTop: 8 }} onClick={() => void daily()}>Note du jour</button>
            <div className="kb-items">
              {list.length === 0 && <div className="label" style={{ padding: 8 }}>{hits ? 'Aucun résultat.' : 'Coffre vide : crée ta première note.'}</div>}
              {list.map((n) => (
                <button key={n.path} className={`kb-item ${cur === n.path ? 'on' : ''}`} onClick={() => void open(n.path)}>
                  <b>{n.title}</b>
                  <small>{n.line || n.path}</small>
                </button>
              ))}
            </div>
          </section>
          <section className="card kb-edit">
            {!cur ? <div className="label">Choisis une note à gauche, ou crée-en une.</div> : (
              <>
                <div className="spread">
                  <span className="mono label trunc">{cur} · {saved ? 'enregistré' : 'enregistrement…'}</span>
                  <div className="row">
                    <button className="btn ghost" onClick={() => setAi(ai ? null : 'summary')}>IA</button>
                    <button className="btn ghost" onClick={() => setMode(mode === 'edit' ? 'view' : 'edit')}>{mode === 'edit' ? 'Aperçu' : 'Modifier'}</button>
                    <button className="btn danger" onClick={remove}>Corbeille</button>
                  </div>
                </div>
                {ai && (
                  <div className="note stack" style={{ marginBottom: 10 }}>
                    <div className="row">
                      {([['summary', 'Résumer'], ['links', 'Suggérer des liens'], ['ask', 'Poser une question']] as const).map(([k, l]) => <button key={k} className={`btn ${ai === k ? '' : 'ghost'}`} onClick={() => setAi(k)}>{l}</button>)}
                    </div>
                    {ai === 'ask' && <input value={aiQ} onChange={(e) => setAiQ(e.target.value)} placeholder="Ta question sur cette note" aria-label="Question" />}
                    <div className="label"><b>Ce texte exact sera envoyé à ton fournisseur IA</b> (il apparaîtra aussi dans l’Assistant et dans Confidentialité › données envoyées). Rien ne part avant ton clic.</div>
                    <textarea readOnly className="mono" rows={5} value={aiPrompt()} aria-label="Texte qui sera envoyé" />
                    <div className="row"><button className="btn" disabled={ai === 'ask' && !aiQ.trim()} onClick={sendAi}>Envoyer à l’IA</button><button className="btn ghost" onClick={() => setAi(null)}>Annuler</button></div>
                  </div>
                )}
                {mode === 'edit'
                  ? <textarea className="kb-text mono" value={text} onChange={(e) => edit(e.target.value)} spellCheck={false} aria-label="Contenu de la note" />
                  : <div className="kb-prev" onClick={onPreviewClick} dangerouslySetInnerHTML={{ __html: html }} />}
              </>
            )}
          </section>
          <section className="card kb-side">
            {cur && links ? (
              <>
                <h2>Rétroliens ({links.backlinks.length})</h2>
                {links.backlinks.length === 0 && <div className="label">Aucune note ne pointe ici.</div>}
                {links.backlinks.map((b) => <button key={b.path} className="linklike kb-ln" onClick={() => void open(b.path)}>{b.title}</button>)}
                <h2 style={{ marginTop: 16 }}>Liens sortants ({links.outgoing.length})</h2>
                {links.outgoing.map((o) => o.path
                  ? <button key={o.target} className="linklike kb-ln" onClick={() => void open(o.path!)}>{o.target}</button>
                  : <button key={o.target} className="kb-ln missing" title="Note inexistante : clic pour la créer" onClick={() => void create(o.target)}>{o.target} <small>(à créer)</small></button>)}
                {links.tags.length > 0 && <><h2 style={{ marginTop: 16 }}>Étiquettes</h2><div className="row">{links.tags.map((t) => <span key={t} className="badge">#{t}</span>)}</div></>}
              </>
            ) : <div className="label">Les rétroliens et liens de la note ouverte s’affichent ici.</div>}
          </section>
        </div>
      )}
    </div>
  );
}

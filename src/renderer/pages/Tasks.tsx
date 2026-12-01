import { useMemo, useState } from 'react';
import type { Task, TaskPriority, TaskStatus } from '../../shared/types';
import { call } from '../api';
import { Badge, Card, ErrorNote, PageHead } from '../components/ui';
import { useCall } from '../hooks';

const COLS: { id: TaskStatus; label: string }[] = [
  { id: 'todo', label: 'À faire' },
  { id: 'doing', label: 'En cours' },
  { id: 'done', label: 'Terminé' },
];
const PRIO: Record<TaskPriority, string> = { high: 'Haute', normal: 'Normale', low: 'Basse' };
const RANK: Record<TaskPriority, number> = { high: 0, normal: 1, low: 2 };
const today = () => new Date().toISOString().slice(0, 10);

export function Tasks() {
  const list = useCall<Task[]>('org:tasks:list');
  const [title, setTitle] = useState('');
  const [prio, setPrio] = useState<TaskPriority>('normal');
  const [due, setDue] = useState('');
  const [project, setProject] = useState('');
  const [filter, setFilter] = useState('');
  const [err, setErr] = useState<string | null>(null);

  const projects = useMemo(() => [...new Set((list.data ?? []).map((t) => t.project).filter(Boolean))].sort(), [list.data]);
  const run = async (fn: () => Promise<unknown>) => {
    setErr(null);
    try {
      await fn();
      list.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };
  const put = (t: Task, patch: Partial<Task>) => call('org:tasks:save', { id: t.id, title: t.title, detail: t.detail, status: t.status, priority: t.priority, due: t.due, project: t.project, ...patch });

  return (
    <>
      <PageHead title="Tâches" sub="Trois colonnes : à faire, en cours, terminé. Les échéances dépassées sont signalées." />
      <Card title="Nouvelle tâche">
        <form className="row" onSubmit={(e) => { e.preventDefault(); void run(async () => { await call('org:tasks:save', { title, detail: '', status: 'todo', priority: prio, due: due || null, project }); setTitle(''); setDue(''); }); }}>
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Que faut-il faire ?" style={{ width: 340 }} maxLength={300} aria-label="Titre" />
          <select value={prio} onChange={(e) => setPrio(e.target.value as TaskPriority)} aria-label="Priorité">{(Object.keys(PRIO) as TaskPriority[]).map((p) => <option key={p} value={p}>Priorité {PRIO[p].toLowerCase()}</option>)}</select>
          <input type="date" value={due} onChange={(e) => setDue(e.target.value)} aria-label="Échéance" />
          <input value={project} onChange={(e) => setProject(e.target.value)} placeholder="Projet (facultatif)" list="proj" style={{ width: 170 }} maxLength={80} aria-label="Projet" />
          <datalist id="proj">{projects.map((p) => <option key={p} value={p} />)}</datalist>
          <button className="btn" type="submit" disabled={!title.trim()}>Ajouter</button>
        </form>
      </Card>
      <ErrorNote error={err ?? list.error} />
      <div className="row" style={{ margin: '14px 0' }}>
        <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filtrer par projet"><option value="">Tous les projets</option>{projects.map((p) => <option key={p}>{p}</option>)}</select>
      </div>
      <div className="grid" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', alignItems: 'start' }}>
        {COLS.map((c) => {
          const items = (list.data ?? []).filter((t) => t.status === c.id && (!filter || t.project === filter)).sort((a, b) => RANK[a.priority] - RANK[b.priority] || (a.due ?? '9').localeCompare(b.due ?? '9'));
          return (
            <Card key={c.id} title={`${c.label} (${items.length})`}>
              <div className="stack">
                {items.length === 0 && <span className="label">Rien ici.</span>}
                {items.map((t) => (
                  <div key={t.id} style={{ borderTop: '1px solid var(--line)', paddingTop: 8 }}>
                    <div><b>{t.title}</b></div>
                    <div className="row" style={{ margin: '4px 0' }}>
                      <Badge kind={t.priority === 'high' ? 'critical' : t.priority === 'low' ? 'unknown' : 'ok'}>{PRIO[t.priority]}</Badge>
                      {t.project && <Badge kind="unknown">{t.project}</Badge>}
                      {t.due && <Badge kind={t.status !== 'done' && t.due < today() ? 'critical' : 'unknown'}>{t.status !== 'done' && t.due < today() ? 'En retard · ' : ''}{new Date(t.due + 'T12:00').toLocaleDateString('fr-FR')}</Badge>}
                    </div>
                    <div className="row">
                      {COLS.filter((x) => x.id !== t.status).map((x) => <button key={x.id} className="btn ghost" onClick={() => void run(() => put(t, { status: x.id }))}>→ {x.label}</button>)}
                      <button className="btn ghost" onClick={() => { if (window.confirm(`Supprimer « ${t.title} » ?`)) void run(() => call('org:tasks:delete', { id: t.id })); }}>Supprimer</button>
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          );
        })}
      </div>
    </>
  );
}

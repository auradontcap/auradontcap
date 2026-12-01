import { useState } from 'react';
import type { Note, Project, ProjectStatus, Task } from '../../shared/types';
import { call } from '../api';
import { Badge, Card, ErrorNote, PageHead } from '../components/ui';
import { useCall } from '../hooks';
import { FILES_START_KEY } from './Files';

const ST: Record<ProjectStatus, string> = { active: 'Actif', paused: 'En pause', done: 'Terminé' };
const blank = { id: undefined as string | undefined, name: '', description: '', path: '', status: 'active' as ProjectStatus };

export function Projects({ go }: { go: (p: string) => void }) {
  const projects = useCall<Project[]>('proj:list');
  const tasks = useCall<Task[]>('org:tasks:list');
  const notes = useCall<Note[]>('org:notes:list');
  const [f, setF] = useState<typeof blank | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const run = async (fn: () => Promise<unknown>) => {
    setErr(null);
    try {
      await fn();
      projects.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };
  const browse = (path: string) => {
    try {
      localStorage.setItem(FILES_START_KEY, path);
    } catch {
      
    }
    go('files');
  };
  const pick = async () => {
    const p = await call<string | null>('sec:pickPath', { kind: 'folder' });
    if (p && f) setF({ ...f, path: p, name: f.name || p.split(/[\\/]/).filter(Boolean).pop() || '' });
  };

  return (
    <>
      <PageHead title="Projets" sub="Chaque projet peut être lié à un dossier. Les tâches dont le champ « Projet » porte son nom, et les notes étiquetées de son nom, y sont comptées." />
      <div className="row" style={{ marginBottom: 14 }}><button className="btn" onClick={() => setF({ ...blank })}>Nouveau projet</button></div>
      <ErrorNote error={err ?? projects.error} />
      {f && (
        <Card title={f.id ? 'Modifier le projet' : 'Nouveau projet'}>
          <div className="stack">
            <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Nom du projet" maxLength={100} aria-label="Nom" autoFocus />
            <textarea rows={3} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="Description (facultatif)" aria-label="Description" />
            <div className="row">
              <input value={f.path} onChange={(e) => setF({ ...f, path: e.target.value })} placeholder="Dossier du projet (facultatif), ex. D:\Projets\Bot" style={{ width: 420 }} aria-label="Dossier" />
              <button className="btn ghost" onClick={() => void pick().catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)))}>Parcourir…</button>
              <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value as ProjectStatus })} aria-label="Statut">{(Object.keys(ST) as ProjectStatus[]).map((s) => <option key={s} value={s}>{ST[s]}</option>)}</select>
            </div>
            <div className="row">
              <button className="btn" disabled={!f.name.trim()} onClick={() => void run(async () => { await call('proj:save', { id: f.id, name: f.name, description: f.description, path: f.path.trim() || null, status: f.status }); setF(null); })}>Enregistrer</button>
              <button className="btn ghost" onClick={() => setF(null)}>Annuler</button>
            </div>
          </div>
        </Card>
      )}
      {projects.data?.length === 0 && !f && <div className="note">Aucun projet. Clique sur « Nouveau projet ».</div>}
      <div className="stack" style={{ marginTop: 14 }}>
        {projects.data?.map((p) => {
          const t = (tasks.data ?? []).filter((x) => x.project === p.name);
          const open = t.filter((x) => x.status !== 'done').length;
          const n = (notes.data ?? []).filter((x) => x.tags.includes(p.name)).length;
          return (
            <Card key={p.id}>
              <div className="spread" style={{ alignItems: 'flex-start' }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="row"><b>{p.name}</b><Badge kind={p.status === 'active' ? 'ok' : p.status === 'paused' ? 'warning' : 'unknown'}>{ST[p.status]}</Badge></div>
                  {p.description && <div style={{ whiteSpace: 'pre-wrap', margin: '4px 0' }}>{p.description}</div>}
                  <div className="label">{p.path ?? 'Aucun dossier lié'}</div>
                  <div className="label">{open} tâche(s) ouverte(s) sur {t.length} · {n} note(s)</div>
                </div>
                <div className="row" style={{ flexWrap: 'nowrap' }}>
                  {p.path && <button className="btn" onClick={() => browse(p.path!)}>Fichiers</button>}
                  {p.path && <button className="btn ghost" onClick={() => void run(() => call('file:reveal', { path: p.path }))}>Explorateur</button>}
                  <button className="btn ghost" onClick={() => setF({ id: p.id, name: p.name, description: p.description, path: p.path ?? '', status: p.status })}>Modifier</button>
                  <button className="btn ghost" onClick={() => { if (window.confirm(`Supprimer la fiche « ${p.name} » ? Le dossier et ses fichiers ne sont pas touchés.`)) void run(() => call('proj:delete', { id: p.id })); }}>Supprimer</button>
                </div>
              </div>
            </Card>
          );
        })}
      </div>
    </>
  );
}

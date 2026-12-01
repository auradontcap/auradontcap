import { useState } from 'react';
import type { AgendaEvent } from '../../shared/types';
import { call } from '../api';
import { Badge, Card, ErrorNote, PageHead } from '../components/ui';
import { useCall } from '../hooks';

const local = (ms: number) => {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
};
const REMIND = [
  { v: '', l: 'Pas de rappel' },
  { v: '0', l: 'À l’heure' },
  { v: '10', l: '10 min avant' },
  { v: '30', l: '30 min avant' },
  { v: '60', l: '1 h avant' },
  { v: '1440', l: '1 jour avant' },
];
const blank = () => ({ id: undefined as string | undefined, title: '', start: local(Date.now() + 3_600_000), end: '', place: '', detail: '', remind: '10' });

export function Agenda() {
  const list = useCall<AgendaEvent[]>('org:events:list');
  const [f, setF] = useState<ReturnType<typeof blank> | null>(null);
  const [past, setPast] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const now = Date.now();

  const run = async (fn: () => Promise<unknown>) => {
    setErr(null);
    try {
      await fn();
      list.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };
  const save = (x: ReturnType<typeof blank>) =>
    run(async () => {
      await call('org:events:save', {
        id: x.id, title: x.title, start: new Date(x.start).getTime(), end: x.end ? new Date(x.end).getTime() : null,
        place: x.place, detail: x.detail, remindMin: x.remind === '' ? null : Number(x.remind),
      });
      setF(null);
    });

  const rows = (list.data ?? []).filter((e) => past || (e.end ?? e.start) >= now);
  const days = new Map<string, AgendaEvent[]>();
  for (const e of rows) {
    const k = new Date(e.start).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    days.set(k, [...(days.get(k) ?? []), e]);
  }

  return (
    <>
      <PageHead title="Agenda" sub="Événements locaux. Les rappels sont de vraies notifications Windows, émises tant que AURADONTCAP est ouvert." />
      <div className="row" style={{ marginBottom: 14 }}>
        <button className="btn" onClick={() => setF(blank())}>Nouvel événement</button>
        <label className="chk"><input type="checkbox" checked={past} onChange={(e) => setPast(e.target.checked)} />Afficher les événements passés</label>
      </div>
      <ErrorNote error={err ?? list.error} />
      {f && (
        <Card title={f.id ? 'Modifier l’événement' : 'Nouvel événement'}>
          <div className="stack">
            <input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="Titre" maxLength={200} aria-label="Titre" autoFocus />
            <div className="row">
              <label className="lbl">Début <input type="datetime-local" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></label>
              <label className="lbl">Fin <input type="datetime-local" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></label>
              <label className="lbl">Rappel <select value={f.remind} onChange={(e) => setF({ ...f, remind: e.target.value })}>{REMIND.map((r) => <option key={r.v} value={r.v}>{r.l}</option>)}</select></label>
            </div>
            <input value={f.place} onChange={(e) => setF({ ...f, place: e.target.value })} placeholder="Lieu (facultatif)" maxLength={200} aria-label="Lieu" />
            <textarea rows={3} value={f.detail} onChange={(e) => setF({ ...f, detail: e.target.value })} placeholder="Détails (facultatif)" aria-label="Détails" />
            <div className="row">
              <button className="btn" disabled={!f.title.trim() || !f.start} onClick={() => void save(f)}>Enregistrer</button>
              <button className="btn ghost" onClick={() => setF(null)}>Annuler</button>
            </div>
          </div>
        </Card>
      )}
      {rows.length === 0 && !f && <div className="note">Aucun événement à venir.</div>}
      {[...days].map(([day, evs]) => (
        <div key={day} style={{ marginTop: 16 }}>
          <Card title={day}>
            <div className="stack">
              {evs.map((e) => (
                <div key={e.id} className="spread" style={{ alignItems: 'flex-start' }}>
                  <div>
                    <b>{new Date(e.start).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}{e.end ? ' – ' + new Date(e.end).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : ''}</b> · {e.title}
                    {e.place && <span className="label"> · {e.place}</span>}
                    {e.remindMin !== null && <> <Badge kind={e.notified ? 'ok' : 'unknown'}>{e.notified ? 'rappel envoyé' : `rappel ${e.remindMin} min avant`}</Badge></>}
                    {e.detail && <div className="label" style={{ whiteSpace: 'pre-wrap' }}>{e.detail}</div>}
                  </div>
                  <div className="row" style={{ flexWrap: 'nowrap' }}>
                    <button className="btn ghost" onClick={() => setF({ id: e.id, title: e.title, start: local(e.start), end: e.end ? local(e.end) : '', place: e.place, detail: e.detail, remind: e.remindMin === null ? '' : String(e.remindMin) })}>Modifier</button>
                    <button className="btn ghost" onClick={() => { if (window.confirm(`Supprimer « ${e.title} » ?`)) void run(() => call('org:events:delete', { id: e.id })); }}>Supprimer</button>
                  </div>
                </div>
              ))}
            </div>
          </Card>
        </div>
      ))}
    </>
  );
}

import { useState } from 'react';
import type { CleanResult, CleanScan, PowerPlan } from '../../shared/types';
import { call } from '../api';
import { ErrorNote, PageHead } from '../components/ui';
import { useCall } from '../hooks';

const mo = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(2)} Go` : `${(b / 1048576).toFixed(1)} Mo`);

function Power() {
  const plans = useCall<PowerPlan[]>('win:power:list');
  const [err, setErr] = useState<string | null>(null);
  const set = async (guid: string) => {
    setErr(null);
    try {
      await call('win:power:set', { guid });
      plans.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <>
      <h3>Mode d’alimentation</h3>
      <ErrorNote error={err ?? plans.error} />
      <div className="row">
        {(plans.data ?? []).map((p) => (
          <button key={p.guid} className={`btn ${p.active ? '' : 'ghost'}`} aria-pressed={p.active} onClick={() => !p.active && void set(p.guid)}>{p.active ? '● ' : ''}{p.name}</button>
        ))}
      </div>
      <p className="label">Modes réellement présents sur ce PC (powercfg). Passer en « Performances élevées » avant de jouer augmente la consommation ; le changement demande une confirmation et se défait ici.</p>
    </>
  );
}

export function Maintenance() {
  const scan = useCall<CleanScan[]>('maint:scan');
  const [sel, setSel] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const rows = scan.data ?? [];
  const total = rows.filter((r) => sel.includes(r.id)).reduce((n, r) => n + r.bytes, 0);

  const clean = async () => {
    setBusy(true); setErr(null); setMsg(null);
    try {
      const r = await call<CleanResult | null>('maint:clean', { ids: sel });
      if (r) setMsg(`${r.deleted} fichier(s) supprimé(s), ${mo(r.freedBytes)} libérés${r.failed ? ` (${r.failed} ignoré(s) car utilisés ou protégés)` : ''}.`);
      scan.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHead title="Optimisation et nettoyage" sub="Mesure réelle des fichiers temporaires de plus de 24 h. Rien n’est supprimé sans ta confirmation, et seuls ces dossiers temporaires sont touchés (jamais tes documents, la corbeille ni le registre)." />
      <ErrorNote error={err ?? scan.error} />
      <table>
        <thead><tr><th /><th>Catégorie</th><th>Fichiers</th><th>Taille</th><th>Dossier</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td><input type="checkbox" aria-label={r.label} disabled={!!r.error || r.files === 0} checked={sel.includes(r.id)} onChange={(e) => setSel((s) => (e.target.checked ? [...s, r.id] : s.filter((x) => x !== r.id)))} /></td>
              <td>{r.label}<div className="label">{r.error ?? r.note}</div></td>
              <td>{r.files}</td><td>{mo(r.bytes)}</td><td className="trunc mono" title={r.root}>{r.root}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row" style={{ marginTop: 12 }}>
        <button className="btn danger" disabled={busy || sel.length === 0} onClick={() => void clean()}>Nettoyer la sélection ({mo(total)})</button>
        <button className="btn ghost" onClick={scan.reload} disabled={busy}>Réanalyser</button>
        {msg && <span className="ok" role="status">{msg}</span>}
      </div>
      <Power />
      <p className="label">Pas encore disponible : profils d’optimisation avancés (arrêt de services, programmes de démarrage).</p>
    </>
  );
}

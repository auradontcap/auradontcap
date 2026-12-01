import type { DiskHealth, RestorePoint } from '../../shared/types';
import { call } from '../api';
import { ErrorNote, PageHead } from '../components/ui';
import { useCall } from '../hooks';

const v = (n: number | null, unit = '') => (n == null ? 'non fourni' : `${n}${unit}`);

export function Backups() {
  const disks = useCall<DiskHealth[]>('win:disks');
  const rp = useCall<{ points: RestorePoint[]; error: string | null }>('win:restorePoints');
  const open = (page: 'backup' | 'recovery') => void call('win:openSettings', { page }).catch(() => undefined);
  return (
    <>
      <PageHead title="Sauvegardes et santé des disques" sub="Données lues telles que Windows les fournit. « non fourni » signifie que le disque ou le pilote ne rapporte pas la valeur : rien n’est estimé. L’application ne crée ni ne restaure de sauvegarde." />
      <h3>Santé des disques</h3>
      <ErrorNote error={disks.error} />
      <table>
        <thead><tr><th>Disque</th><th>Type</th><th>Taille</th><th>État Windows</th><th>Température</th><th>Usure</th><th>Heures</th><th>Erreurs lec./écr.</th></tr></thead>
        <tbody>
          {(disks.data ?? []).map((d) => (
            <tr key={d.name}>
              <td>{d.name}</td><td>{d.media} · {d.bus}</td><td>{v(d.sizeGB, ' Go')}</td>
              <td className={d.health === 'Healthy' ? 'ok' : 'err'}>{d.health || '—'}{d.status && d.status !== 'OK' ? ` (${d.status})` : ''}</td>
              <td>{v(d.tempC, ' °C')}</td><td>{v(d.wear, ' %')}</td><td>{v(d.powerOnHours, ' h')}</td><td>{v(d.readErrors)} / {v(d.writeErrors)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="label">« Healthy » est l’avis du sous-système de stockage de Windows, pas un diagnostic SMART complet constructeur.</p>
      <h3>Points de restauration</h3>
      {rp.data?.error && <p className="err">⚠ Lecture impossible : {rp.data.error} (les droits administrateur ou la protection du système sont peut-être requis).</p>}
      {rp.data && !rp.data.error && rp.data.points.length === 0 && <p className="label">Aucun point de restauration : la protection du système est probablement désactivée.</p>}
      {(rp.data?.points.length ?? 0) > 0 && (
        <table><thead><tr><th>Date</th><th>Description</th><th>Type</th></tr></thead>
          <tbody>{rp.data!.points.map((p) => <tr key={p.seq ?? p.description}><td>{p.date ? new Date(p.date).toLocaleString('fr-FR') : '—'}</td><td>{p.description}</td><td>{p.type}</td></tr>)}</tbody></table>
      )}
      <div className="row" style={{ marginTop: 12 }}>
        <button className="btn" onClick={() => open('backup')}>Ouvrir Sauvegarde Windows</button>
        <button className="btn ghost" onClick={() => open('recovery')}>Ouvrir Récupération</button>
      </div>
    </>
  );
}

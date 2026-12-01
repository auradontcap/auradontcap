import { useMemo, useState } from 'react';
import type { ServiceAction, WinDevice, WinApp, WinDriver, WinHotfix, WinService, WinStartup } from '../../shared/types';
import { call } from '../api';
import { ErrorNote, PageHead } from '../components/ui';
import { useCall } from '../hooks';

type Tab = 'apps' | 'services' | 'startup' | 'drivers' | 'devices' | 'updates';
const TABS: { id: Tab; label: string }[] = [
  { id: 'apps', label: 'Applications' },
  { id: 'services', label: 'Services' },
  { id: 'startup', label: 'Démarrage' },
  { id: 'drivers', label: 'Pilotes' },
  { id: 'devices', label: 'Périphériques' },
  { id: 'updates', label: 'Mises à jour' },
];
const has = (q: string, ...f: (string | null | undefined)[]) => f.join(' ').toLowerCase().includes(q.toLowerCase());
const open = (page: 'update' | 'apps' | 'startup' | 'security') => call('win:openSettings', { page }).catch(() => undefined);

export function WindowsManager({ initial = 'apps' }: { initial?: Tab }) {
  const [tab, setTab] = useState<Tab>(initial);
  const [q, setQ] = useState('');
  return (
    <>
      <PageHead title="Windows" sub="Données lues sur ton PC via PowerShell (Windows requis). Toute modification de service demande une confirmation ; les services de sécurité et du cœur de Windows sont protégés." />
      <div className="row" role="tablist" style={{ marginBottom: 12 }}>
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={`btn ${tab === t.id ? '' : 'ghost'}`} onClick={() => { setTab(t.id); setQ(''); }}>{t.label}</button>
        ))}
        {tab !== 'updates' && <input placeholder="Rechercher…" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 280 }} />}
      </div>
      {tab === 'apps' && <Apps q={q} />}
      {tab === 'services' && <Services q={q} />}
      {tab === 'startup' && <Startup q={q} />}
      {tab === 'drivers' && <Drivers q={q} />}
      {tab === 'devices' && <Devices q={q} />}
      {tab === 'updates' && <Updates />}
    </>
  );
}

function Apps({ q }: { q: string }) {
  const r = useCall<WinApp[]>('win:apps');
  const rows = useMemo(() => (r.data ?? []).filter((a) => has(q, a.name, a.publisher)), [r.data, q]);
  return (
    <>
      <ErrorNote error={r.error} />
      <p className="label">{r.loading ? 'Lecture du registre…' : `${rows.length} application(s).`} La désinstallation passe par les Paramètres Windows. <button className="btn ghost" onClick={() => void open('apps')}>Ouvrir Applications installées</button></p>
      <table><thead><tr><th>Nom</th><th>Version</th><th>Éditeur</th><th>Taille</th></tr></thead>
        <tbody>{rows.map((a) => <tr key={a.name}><td>{a.name}</td><td className="mono">{a.version || '—'}</td><td>{a.publisher || '—'}</td><td>{a.sizeMB != null ? `${a.sizeMB} Mo` : '—'}</td></tr>)}</tbody></table>
    </>
  );
}

function Services({ q }: { q: string }) {
  const r = useCall<WinService[]>('win:services');
  const [err, setErr] = useState<string | null>(null);
  const [onlyRun, setOnlyRun] = useState(false);
  const rows = useMemo(() => (r.data ?? []).filter((s) => has(q, s.name, s.displayName) && (!onlyRun || s.state === 'Running')).slice(0, 400), [r.data, q, onlyRun]);
  const act = async (s: WinService, action: ServiceAction) => {
    setErr(null);
    try {
      await call('win:service:action', { name: s.name, action });
      r.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <>
      <ErrorNote error={err ?? r.error} />
      <div className="row"><label className="chk"><input type="checkbox" checked={onlyRun} onChange={(e) => setOnlyRun(e.target.checked)} />En cours d’exécution seulement</label><span className="label">{rows.length} service(s). Les modifications exigent les droits administrateur.</span></div>
      <table><thead><tr><th>Service</th><th>État</th><th>Démarrage</th><th>Compte</th><th /></tr></thead>
        <tbody>{rows.map((s) => (
          <tr key={s.name}>
            <td title={s.path}>{s.displayName || s.name}<div className="label mono">{s.name}</div></td>
            <td>{s.state}</td><td>{s.startMode}</td><td className="trunc">{s.account}</td>
            <td>{s.protected ? <span className="label" title="Service de sécurité ou du cœur de Windows">🔒 protégé</span> : (
              <div className="row" style={{ gap: 6 }}>
                {s.state === 'Running' ? <><button className="btn ghost" onClick={() => void act(s, 'stop')}>Arrêter</button><button className="btn ghost" onClick={() => void act(s, 'restart')}>Redémarrer</button></> : <button className="btn ghost" onClick={() => void act(s, 'start')}>Démarrer</button>}
                <select aria-label={`Type de démarrage de ${s.name}`} value="" onChange={(e) => e.target.value && void act(s, e.target.value as ServiceAction)}>
                  <option value="">Démarrage…</option><option value="auto">Automatique</option><option value="manual">Manuel</option><option value="disabled">Désactivé</option>
                </select>
              </div>)}</td>
          </tr>))}</tbody></table>
    </>
  );
}

function Startup({ q }: { q: string }) {
  const r = useCall<WinStartup[]>('win:startup');
  const rows = (r.data ?? []).filter((s) => has(q, s.name, s.command));
  return (
    <>
      <ErrorNote error={r.error} />
      <p className="label">{rows.length} programme(s) de démarrage (registre et dossier Démarrage). Pour les activer/désactiver : <button className="btn ghost" onClick={() => void open('startup')}>Ouvrir Applications au démarrage</button></p>
      <table><thead><tr><th>Nom</th><th>Commande</th><th>Emplacement</th><th>Utilisateur</th></tr></thead>
        <tbody>{rows.map((s, i) => <tr key={s.name + i}><td>{s.name}</td><td className="trunc mono" title={s.command}>{s.command}</td><td className="trunc">{s.location}</td><td>{s.user}</td></tr>)}</tbody></table>
    </>
  );
}

function Drivers({ q }: { q: string }) {
  const r = useCall<WinDriver[]>('win:drivers');
  const rows = (r.data ?? []).filter((d) => has(q, d.device, d.manufacturer, d.class)).slice(0, 500);
  return (
    <>
      <ErrorNote error={r.error} />
      <p className="label">{rows.length} pilote(s) signé(s). Lecture seule : l’application n’installe ni ne modifie aucun pilote.</p>
      <table><thead><tr><th>Périphérique</th><th>Classe</th><th>Fabricant</th><th>Version</th><th>Date</th></tr></thead>
        <tbody>{rows.map((d, i) => <tr key={d.device + i}><td>{d.device}</td><td>{d.class}</td><td>{d.manufacturer}</td><td className="mono">{d.version}</td><td>{d.date ? new Date(d.date).toLocaleDateString('fr-FR') : '—'}</td></tr>)}</tbody></table>
    </>
  );
}

function Updates() {
  const r = useCall<WinHotfix[]>('win:hotfixes');
  return (
    <>
      <p className="label">La recherche de nouvelles mises à jour est faite par Windows Update lui-même (rien n’est installé par AURADONTCAP). <button className="btn" onClick={() => void open('update')}>Ouvrir Windows Update</button></p>
      <ErrorNote error={r.error} />
      <h3>Correctifs installés ({r.data?.length ?? 0})</h3>
      <table><thead><tr><th>Identifiant</th><th>Type</th><th>Installé le</th></tr></thead>
        <tbody>{(r.data ?? []).map((h) => <tr key={h.id}><td className="mono">{h.id}</td><td>{h.description}</td><td>{h.installedOn ? new Date(h.installedOn).toLocaleDateString('fr-FR') : '—'}</td></tr>)}</tbody></table>
    </>
  );
}

function Devices({ q }: { q: string }) {
  const r = useCall<WinDevice[]>('win:devices');
  const rows = (r.data ?? []).filter((d) => has(q, d.name, d.class, d.manufacturer));
  return (
    <>
      <ErrorNote error={r.error} />
      <p className="label">{rows.length} périphérique(s) actuellement branchés (claviers, souris, écrans, audio, USB, Bluetooth, réseau, caméras, imprimantes…). Lecture seule.</p>
      <table><thead><tr><th>Périphérique</th><th>Classe</th><th>Fabricant</th><th>État</th></tr></thead>
        <tbody>{rows.map((d, i) => <tr key={d.name + i}><td>{d.name}</td><td>{d.class}</td><td>{d.manufacturer || '—'}</td><td className={d.status === 'OK' ? 'ok' : 'err'}>{d.status}</td></tr>)}</tbody></table>
    </>
  );
}

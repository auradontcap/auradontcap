import { useState } from 'react';
import type { FirewallProfile, FirewallRule } from '../../shared/types';
import { call } from '../api';
import { Badge, Card, ErrorNote, PageHead } from '../components/ui';
import { useCall } from '../hooks';

export function Firewall() {
  const profiles = useCall<FirewallProfile[]>('sec:firewall:status');
  const [query, setQuery] = useState('');
  const [submitted, setSubmitted] = useState('');
  const rules = useCall<FirewallRule[]>('sec:firewall:rules', { query: submitted }, [submitted]);
  const [err, setErr] = useState<string | null>(null);

  async function toggle(r: FirewallRule) {
    setErr(null);
    try {
      await call('sec:firewall:toggleRule', { name: r.name, displayName: r.displayName, enable: !r.enabled });
      rules.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <>
      <PageHead title="Pare-feu Windows" sub="Lecture de l’état réel. Aucune règle n’est modifiée sans votre confirmation, et le pare-feu n’est jamais désactivé globalement par AURADONTCAP." />
      <ErrorNote error={profiles.error} />
      <div className="grid g3">
        {profiles.data?.map((p) => (
          <Card key={p.name} title={`Profil ${p.name}`}>
            <Badge kind={p.enabled ? 'ok' : 'warning'}>{p.enabled ? 'activé' : 'désactivé'}</Badge>
            <div className="label" style={{ marginTop: 8 }}>Entrant par défaut : {p.defaultInbound}<br />Sortant par défaut : {p.defaultOutbound}</div>
          </Card>
        ))}
      </div>
      <div style={{ marginTop: 16 }}>
        <Card title="Règles (200 premières correspondances)">
          <div className="row" style={{ marginBottom: 10 }}>
            <input placeholder="Filtrer par nom d’application ou de règle…" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && setSubmitted(query)} style={{ width: 340 }} />
            <button className="btn" onClick={() => setSubmitted(query)}>Rechercher</button>
          </div>
          <ErrorNote error={err ?? rules.error} />
          {rules.loading && <span className="label">Lecture des règles (peut prendre quelques secondes)…</span>}
          {!!rules.data?.length && (
            <table>
              <thead><tr><th>Règle</th><th>Sens</th><th>Action</th><th>État</th><th /></tr></thead>
              <tbody>{rules.data.map((r) => (
                <tr key={r.name}>
                  <td className="trunc" title={r.displayName}>{r.displayName}</td><td>{r.direction}</td><td>{r.action}</td>
                  <td><Badge kind={r.enabled ? 'ok' : 'unknown'}>{r.enabled ? 'activée' : 'désactivée'}</Badge></td>
                  <td><button className="btn ghost" onClick={() => void toggle(r)}>{r.enabled ? 'Désactiver…' : 'Activer…'}</button></td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </Card>
      </div>
    </>
  );
}

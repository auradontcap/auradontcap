import type { OtherAntivirus, SecurityCheck, SecurityEvent } from '../../shared/types';
import { Badge, Card, ErrorNote, PageHead, when } from '../components/ui';
import { useCall } from '../hooks';

const LABEL: Record<SecurityCheck['state'], string> = { ok: 'OK', warning: 'À surveiller', critical: 'Critique', unknown: 'Inconnu' };

export function Realtime() {
  const diag = useCall<SecurityCheck[]>('sec:diagnostic');
  const events = useCall<SecurityEvent[]>('sec:events');
  const others = useCall<OtherAntivirus[]>('sec:others');

  return (
    <>
      <PageHead title="Protection en temps réel" sub="Diagnostic factuel de vos protections Windows. Il n’y a volontairement pas de « score de sécurité » : chaque ligne est une valeur lue sur votre système." />
      <Card title="Diagnostic" right={<button className="btn ghost" onClick={() => { diag.reload(); events.reload(); others.reload(); }}>Relancer</button>}>
        <ErrorNote error={diag.error} />
        {diag.loading && <span className="label">Vérification en cours…</span>}
        <table><tbody>
          {diag.data?.map((c) => (
            <tr key={c.id}><td style={{ width: 280 }}>{c.title}</td><td style={{ width: 120 }}><Badge kind={c.state}>{LABEL[c.state]}</Badge></td><td className="label">{c.detail}</td></tr>
          ))}
        </tbody></table>
      </Card>

      <div className="grid g2" style={{ marginTop: 16 }}>
        <Card title="Autres antivirus détectés (Centre de sécurité Windows)">
          <ErrorNote error={others.error} />
          {others.data?.length === 0 && <span className="label">Aucun produit déclaré.</span>}
          {others.data?.map((o) => (
            <div key={o.name} className="spread" style={{ marginBottom: 4 }}>
              <span>{o.name}</span>
              <span className="row"><Badge kind={o.realTimeOn ? 'ok' : 'unknown'}>temps réel {o.realTimeOn === null ? '?' : o.realTimeOn ? 'actif' : 'inactif'}</Badge></span>
            </div>
          ))}
          <p className="label">L’état est déduit du champ productState, non documenté officiellement par Microsoft : à considérer comme indicatif. Évitez deux antivirus actifs en temps réel en même temps.</p>
        </Card>

        <Card title="Événements de sécurité récents (journal Defender)">
          <ErrorNote error={events.error} />
          {events.data?.length === 0 && <span className="label">Aucun événement notable.</span>}
          <div style={{ maxHeight: 320, overflowY: 'auto' }}>
            {events.data?.map((e, i) => (
              <div key={i} style={{ marginBottom: 8 }}>
                <Badge kind={e.level === 'info' ? 'ok' : e.level}>{e.source}</Badge> <span className="label">{when(e.at)}</span>
                <div>{e.message}</div>
              </div>
            ))}
          </div>
        </Card>
      </div>
      <p className="note" style={{ marginTop: 16 }}>
        AURADONTCAP s’appuie sur la protection comportementale de Microsoft Defender. Il n’ajoute pas de moteur de détection comportemental propre : cette capacité serait fausse si elle était affichée.
      </p>
    </>
  );
}

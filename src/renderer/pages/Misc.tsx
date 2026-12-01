import { useEffect, useState } from 'react';
import type { AlertRule, DataSentRecord, ModuleStatus, StaticSystemInfo } from '../../shared/types';
import { call } from '../api';
import { Badge, Bar, Card, ErrorNote, PageHead, gb, mbps, when, Sensor } from '../components/ui';
import { useCall, useSamples } from '../hooks';

interface LogEntry { at: number; level: string; scope: string; message: string }

export function Privacy() {
  const sent = useCall<DataSentRecord[]>('ai:datasent:list');
  return (
    <>
      <PageHead title="Confidentialité" sub="Tout ce qui est envoyé à un fournisseur d’IA est consigné ici : quand, à qui, quelles catégories de données, quelle taille." />
      <Card title="Données transmises aux fournisseurs d’IA" right={<button className="btn ghost" onClick={sent.reload}>Actualiser</button>}>
        <ErrorNote error={sent.error} />
        {sent.data?.length === 0 && <span className="label">Rien n’a encore été envoyé.</span>}
        {!!sent.data?.length && (
          <table>
            <thead><tr><th>Date</th><th>Fournisseur</th><th>Modèle</th><th>Contenu</th><th>Taille</th></tr></thead>
            <tbody>{sent.data.map((r, i) => (
              <tr key={i}>
                <td>{when(r.at)}</td>
                <td>{r.providerLabel} <Badge kind={r.local ? 'ok' : 'partial'}>{r.local ? 'local' : 'cloud'}</Badge></td>
                <td className="mono">{r.model}</td><td>{r.categories.join(', ')}</td><td>{r.approxChars} car.</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </Card>
      <p className="note" style={{ marginTop: 16 }}>
        Les conversations et la mémoire sont stockées uniquement sur ce PC (fichier local). Les clés API sont chiffrées par Windows (DPAPI) et ne reviennent jamais dans l’interface. Les fournisseurs « local » (Ollama, LM Studio) ne font sortir aucune donnée du PC. Les résumés système ne sont joints que si vous cochez l’option message par message.
      </p>
    </>
  );
}

export function Logs() {
  const logs = useCall<LogEntry[]>('app:logs');
  return (
    <>
      <PageHead title="Journaux" sub="Journal local d’AURADONTCAP, dont les actions sensibles (niveau « audit »). Les clés API sont masquées." />
      <Card title="Événements" right={<button className="btn ghost" onClick={logs.reload}>Actualiser</button>}>
        <ErrorNote error={logs.error} />
        <div style={{ maxHeight: '65vh', overflowY: 'auto' }}>
          <table><tbody>
            {[...(logs.data ?? [])].reverse().map((l, i) => (
              <tr key={i}><td className="mono" style={{ width: 160 }}>{when(l.at)}</td><td style={{ width: 80 }}><Badge kind={l.level === 'error' ? 'critical' : l.level === 'warn' ? 'warning' : l.level === 'audit' ? 'partial' : 'ok'}>{l.level}</Badge></td><td style={{ width: 110 }}>{l.scope}</td><td>{l.message}</td></tr>
            ))}
          </tbody></table>
        </div>
      </Card>
    </>
  );
}

export function SystemInfo() {
  const info = useCall<StaticSystemInfo>('mon:static');
  return (
    <>
      <PageHead title="Informations système" sub="Lues sur votre machine (pas de matériel « de référence » supposé)." />
      <ErrorNote error={info.error} />
      {info.loading && <span className="label">Lecture…</span>}
      {info.data && (
        <Card>
          <table><tbody>
            <tr><td className="label">Windows</td><td>{info.data.os}</td></tr>
            <tr><td className="label">Processeur</td><td>{info.data.cpu} — {info.data.cores} cœurs / {info.data.threads} threads</td></tr>
            <tr><td className="label">Carte mère</td><td>{info.data.motherboard}</td></tr>
            <tr><td className="label">BIOS</td><td>{info.data.bios}</td></tr>
            <tr><td className="label">Mémoire</td><td>{info.data.ramModules}</td></tr>
            <tr><td className="label">GPU</td><td>{info.data.gpus.join(' · ') || 'non détecté'}</td></tr>
            {info.data.disks.map((d, i) => (
              <tr key={i}><td className="label">Disque {i + 1}</td><td>{d.name} ({d.type}, {gb(d.sizeB)} Go) — SMART : {d.smart}</td></tr>
            ))}
          </tbody></table>
        </Card>
      )}
    </>
  );
}

export function Storage() {
  const { last } = useSamples('storage');
  return (
    <>
      <PageHead title="Stockage" sub="Occupation réelle des volumes. L’analyse détaillée par dossier et le nettoyage arrivent en phase 7." />
      <div className="grid g2">
        {last?.disks.map((d) => (
          <Card key={d.mount} title={`${d.mount} (${d.fs})`}>
            <div className="stat">{d.usePct}%</div>
            <Bar pct={d.usePct} hotAt={90} />
            <div className="label">{gb(d.usedB)} Go utilisés sur {gb(d.sizeB)} Go · libre {gb(d.sizeB - d.usedB)} Go</div>
          </Card>
        ))}
      </div>
    </>
  );
}

export function Network() {
  const { last } = useSamples('network');
  return (
    <>
      <PageHead title="Réseau" sub="Débit de l’interface par défaut. Connexions actives, consommation par application et diagnostics : phase 7." />
      <Card title="Débit actuel">
        <div className="stat"><Sensor r={last?.net} fmt={(v) => `↓ ${mbps(v.rxBps)}   ↑ ${mbps(v.txBps)}`} /></div>
        <div className="label"><Sensor r={last?.net} fmt={(v) => `Interface : ${v.iface}`} /></div>
      </Card>
    </>
  );
}

export function Settings() {
  const rules = useCall<AlertRule[]>('mon:alerts:get');
  const [err, setErr] = useState<string | null>(null);
  const names: Record<AlertRule['metric'], string> = {
    'cpu.load': 'Charge CPU (%)', 'cpu.temp': 'Température CPU (°C)', 'mem.usedPct': 'Mémoire utilisée (%)',
    'gpu.temp': 'Température GPU (°C)', 'gpu.load': 'Charge GPU (%)', 'disk.usePct': 'Disque le plus plein (%)',
  };
  const lhm = useCall<string>('mon:lhm:get');
  const [lhmUrl, setLhmUrl] = useState('');
  const [lhmMsg, setLhmMsg] = useState<string | null>(null);
  useEffect(() => { if (lhm.data) setLhmUrl(lhm.data); }, [lhm.data]);
  async function saveLhm() {
    setErr(null);
    setLhmMsg(null);
    try {
      await call('mon:lhm:set', { url: lhmUrl });
      setLhmMsg('Adresse enregistrée.');
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }
  async function save(next: AlertRule[]) {
    try {
      await call('mon:alerts:set', next);
      rules.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }
  return (
    <>
      <PageHead title="Paramètres" sub="Alertes de monitoring. Les autres réglages (voix, démarrage Windows, sauvegardes…) arrivent avec leurs modules." />
      <Card title="Alertes matérielles">
        <ErrorNote error={err ?? rules.error} />
        <table><tbody>
          {rules.data?.map((r) => (
            <tr key={r.id}>
              <td><label className="row"><input type="checkbox" checked={r.enabled} onChange={(e) => void save(rules.data!.map((x) => (x.id === r.id ? { ...x, enabled: e.target.checked } : x)))} />{names[r.metric]}</label></td>
              <td><input type="number" value={r.threshold} min={1} max={200} style={{ width: 80 }} onChange={(e) => void save(rules.data!.map((x) => (x.id === r.id ? { ...x, threshold: Number(e.target.value) } : x)))} /></td>
            </tr>
          ))}
        </tbody></table>
        <p className="label">Une alerte n’est émise que si le capteur est réellement disponible, avec un délai de 5 minutes entre deux alertes identiques. Les alertes sont inscrites au journal.</p>
      </Card>
      <div style={{ marginTop: 16 }}>
        <Card title="LibreHardwareMonitor">
          <div className="stack">
            <p className="label" style={{ margin: 0 }}>Adresse de son serveur web (Options › Remote Web Server). Seules les adresses locales sont acceptées.</p>
            <div className="row">
              <input value={lhmUrl} onChange={(e) => setLhmUrl(e.target.value)} style={{ width: 360 }} aria-label="Adresse LibreHardwareMonitor" />
              <button className="btn" onClick={() => void saveLhm()}>Enregistrer</button>
              {lhmMsg && <span className="label">{lhmMsg}</span>}
            </div>
          </div>
        </Card>
      </div>
    </>
  );
}

export function Planned({ moduleId, title }: { moduleId: string; title: string }) {
  const mods = useCall<ModuleStatus[]>('app:modules');
  const m = mods.data?.find((x) => x.id === moduleId);
  return (
    <>
      <PageHead title={title} />
      <Card>
        <div className="stack">
          {m && <div className="row"><Badge kind={m.state}>{m.state === 'planned' ? 'pas encore construit' : m.state}</Badge><span className="label">Phase {m.phase}</span></div>}
          <div>{m?.note ?? 'Module à venir.'}</div>
          <p className="note">Cette page n’affiche volontairement aucune fausse donnée : elle sera remplacée par le module réel lors de sa phase.</p>
        </div>
      </Card>
    </>
  );
}

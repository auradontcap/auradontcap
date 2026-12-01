import { useEffect, useState } from 'react';
import type { DefenderStatus, QuarantineItem, ScanState, ThreatRecord } from '../../shared/types';
import { call, on } from '../api';
import { Badge, Card, ErrorNote, PageHead, when } from '../components/ui';
import { useCall } from '../hooks';

function useElapsed(s: ScanState | null): string {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!s?.running) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [s?.running]);
  if (!s?.startedAt) return '—';
  const sec = Math.floor(((s.finishedAt ?? Date.now()) - s.startedAt) / 1000);
  return `${Math.floor(sec / 60)} min ${sec % 60} s`;
}

export function Antivirus() {
  const status = useCall<DefenderStatus>('sec:defender:status');
  const threats = useCall<ThreatRecord[]>('sec:threats');
  const quarantine = useCall<{ items: QuarantineItem[]; raw: string }>('sec:quarantine:list');
  const scanState = useCall<ScanState>('sec:scan:state');
  const [scan, setScan] = useState<ScanState | null>(null);
  const [customPath, setCustomPath] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [vtKey, setVtKey] = useState('');
  const [vt, setVt] = useState<string | null>(null);

  useEffect(() => on<ScanState>('sec:scan:event', (s) => {
    setScan(s);
    if (!s.running) {
      status.reload();
      threats.reload();
    }
  }), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (scanState.data) setScan(scanState.data); }, [scanState.data]);
  const elapsed = useElapsed(scan);

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    setErr(null);
    setMsg(null);
    try {
      await fn();
      if (ok) setMsg(ok);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const start = (type: 'quick' | 'full' | 'custom', path?: string) => act(async () => setScan(await call<ScanState>('sec:scan:start', { type, path })));
  const d = status.data;

  return (
    <>
      <PageHead title="Antivirus" sub="Moteur : Microsoft Defender. AURADONTCAP le pilote, il ne le remplace pas et ne le désactive jamais." />
      <ErrorNote error={err ?? status.error} />
      {msg && <p className="label">{msg}</p>}

      <div className="grid g2">
        <Card title="État de Defender" right={<button className="btn ghost" onClick={() => void act(async () => { await call('sec:signatures:update'); status.reload(); }, 'Signatures mises à jour.')}>Mettre à jour les signatures</button>}>
          {d && (
            <table><tbody>
              <tr><td className="label">Antivirus</td><td><Badge kind={d.antivirusEnabled ? 'ok' : 'warning'}>{d.antivirusEnabled ? 'actif' : 'inactif'}</Badge></td></tr>
              <tr><td className="label">Protection temps réel</td><td><Badge kind={d.realTimeProtection ? 'ok' : 'critical'}>{d.realTimeProtection ? 'active' : 'inactive'}</Badge></td></tr>
              <tr><td className="label">Surveillance comportementale</td><td>{d.behaviorMonitor === null ? '—' : d.behaviorMonitor ? 'active' : 'inactive'}</td></tr>
              <tr><td className="label">Protection falsification</td><td>{d.tamperProtection === null ? '—' : d.tamperProtection ? 'active' : 'inactive'}</td></tr>
              <tr><td className="label">Signatures</td><td>{d.signatureVersion ?? '—'} · {when(d.signatureUpdatedAt)}</td></tr>
              <tr><td className="label">Dernière analyse rapide</td><td>{when(d.lastQuickScan)}</td></tr>
              <tr><td className="label">Dernière analyse complète</td><td>{when(d.lastFullScan)}</td></tr>
            </tbody></table>
          )}
          {status.loading && <span className="label">Lecture…</span>}
        </Card>

        <Card title="Analyses">
          <div className="stack">
            <div className="row">
              <button className="btn" disabled={scan?.running} onClick={() => void start('quick')}>Analyse rapide</button>
              <button className="btn" disabled={scan?.running} onClick={() => void start('full')}>Analyse complète</button>
            </div>
            <div className="row">
              <input placeholder="Fichier ou dossier à analyser (chemin absolu)" value={customPath} onChange={(e) => setCustomPath(e.target.value)} style={{ flex: 1, minWidth: 200 }} />
              <button className="btn ghost" onClick={() => void act(async () => { const p = await call<string | null>('sec:pickPath', { kind: 'folder' }); if (p) setCustomPath(p); })}>Dossier…</button>
              <button className="btn ghost" onClick={() => void act(async () => { const p = await call<string | null>('sec:pickPath', { kind: 'file' }); if (p) setCustomPath(p); })}>Fichier…</button>
              <button className="btn" disabled={scan?.running || !customPath} onClick={() => void start('custom', customPath)}>Analyser</button>
            </div>
            {scan?.type && (
              <div className="note">
                <div><Badge kind={scan.running ? 'warning' : scan.exitOk ? 'ok' : 'critical'}>{scan.running ? 'en cours' : scan.exitOk ? 'terminée' : 'échec'}</Badge> Analyse {scan.type === 'quick' ? 'rapide' : scan.type === 'full' ? 'complète' : 'personnalisée'} · temps écoulé : {elapsed}</div>
                {scan.message && <div style={{ marginTop: 4 }}>{scan.message}</div>}
                <div style={{ marginTop: 4 }}>Defender n’expose pas le nombre de fichiers analysés ni un pourcentage : seuls l’état et le temps écoulé sont fiables. Les menaces trouvées apparaissent ci-dessous à la fin.</div>
              </div>
            )}
          </div>
        </Card>
      </div>

      <div style={{ marginTop: 16 }}>
        <Card title="Menaces détectées (historique Defender)" right={<button className="btn ghost" onClick={threats.reload}>Actualiser</button>}>
          <ErrorNote error={threats.error} />
          {threats.data?.length === 0 && <span className="label">Aucune détection dans l’historique.</span>}
          {!!threats.data?.length && (
            <table>
              <thead><tr><th>Menace</th><th>Gravité</th><th>Emplacement</th><th>Date</th><th>Statut</th></tr></thead>
              <tbody>{threats.data.map((t) => (
                <tr key={t.id}><td>{t.name}</td><td>{t.severity ?? '—'}</td><td className="trunc mono" title={t.resources.join('\n')}>{t.resources[0] ?? '—'}</td><td>{when(t.detectedAt)}</td><td>{t.status ?? '—'}</td></tr>
              ))}</tbody>
            </table>
          )}
        </Card>
      </div>

      <div style={{ marginTop: 16 }}>
        <Card title="Quarantaine" right={<button className="btn ghost" onClick={quarantine.reload}>Actualiser</button>}>
          <ErrorNote error={quarantine.error} />
          {quarantine.data?.items.length === 0 && <span className="label">Aucun élément reconnu en quarantaine.</span>}
          {!!quarantine.data?.items.length && (
            <table>
              <thead><tr><th>Nom</th><th>Emplacement d’origine</th><th>Moteur</th><th /></tr></thead>
              <tbody>{quarantine.data.items.map((q) => (
                <tr key={q.id}>
                  <td>{q.name}</td><td className="trunc mono" title={q.originalPath ?? ''}>{q.originalPath ?? '—'}</td><td>{q.engine}</td>
                  <td><button className="btn ghost" onClick={() => void act(async () => { await call('sec:quarantine:restore', { name: q.name, path: q.originalPath }); quarantine.reload(); })}>Restaurer…</button></td>
                </tr>
              ))}</tbody>
            </table>
          )}
          {quarantine.data && quarantine.data.items.length === 0 && quarantine.data.raw.trim() && (
            <details style={{ marginTop: 8 }}><summary className="label">Sortie brute de Defender</summary><pre className="mono">{quarantine.data.raw}</pre></details>
          )}
          <p className="label" style={{ marginTop: 8 }}>La suppression définitive se fait dans Sécurité Windows ; elle sera ajoutée ici après validation sur votre configuration.</p>
        </Card>
      </div>

      <div style={{ marginTop: 16 }}>
        <Card title="Réputation d’un fichier (VirusTotal)">
          <div className="stack">
            <p className="label" style={{ margin: 0 }}>Seule l’empreinte SHA-256 est envoyée, après votre confirmation. Le fichier lui-même n’est jamais transmis.</p>
            <div className="row">
              <input type="password" autoComplete="off" placeholder="Clé API VirusTotal" value={vtKey} onChange={(e) => setVtKey(e.target.value)} style={{ width: 260 }} />
              <button className="btn ghost" disabled={vtKey.length < 8} onClick={() => void act(async () => { await call('sec:vt:setKey', { secret: vtKey }); setVtKey(''); }, 'Clé enregistrée.')}>Enregistrer</button>
              <button className="btn" onClick={() => void act(async () => {
                const p = await call<string | null>('sec:pickPath', { kind: 'file' });
                if (!p) return;
                const r = await call<{ cancelled: boolean; sha256: string; known?: boolean; stats?: Record<string, number> }>('sec:vt:lookup', { path: p });
                setVt(r.cancelled ? `Annulé. SHA-256 : ${r.sha256}` : r.known ? `SHA-256 ${r.sha256}\n${Object.entries(r.stats ?? {}).map(([k, v]) => `${k}: ${v}`).join(' · ')}` : `SHA-256 ${r.sha256}\nFichier inconnu de VirusTotal (ce n’est ni bon ni mauvais signe).`);
              })}>Vérifier un fichier…</button>
            </div>
            {vt && <pre className="mono" style={{ whiteSpace: 'pre-wrap' }}>{vt}</pre>}
          </div>
        </Card>
      </div>
    </>
  );
}

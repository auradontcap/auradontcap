import { useState } from 'react';
import { call } from '../api';
import { useCall, useSamples } from '../hooks';
import { Bar, Card, ErrorNote, PageHead, Sensor, gb, mbps } from '../components/ui';
import { LiveChart } from '../components/LiveChart';

export function Monitoring() {
  const { samples, last } = useSamples('monitoring');
  if (!last) return <PageHead title="Monitoring" sub="Première mesure en cours…" />;
  const memPct = (last.mem.usedB / last.mem.totalB) * 100;

  return (
    <>
      <PageHead title="Monitoring matériel" sub="Mesures natives de ton PC (sans logiciel tiers), une fois par seconde tant que cette page est ouverte ; toutes les courbes partagent le même axe de temps." />
      <div className="grid g2">
        <Card title="Processeur" right={<span className="label">{last.cpu.speedGHz !== null ? `${last.cpu.speedGHz.toFixed(2)} GHz` : 'fréquence indisponible'}</span>}>
          <div className="stat">{last.cpu.load}%</div>
          <LiveChart samples={samples} unit="%" max={100} series={[{ label: 'Charge', get: (s) => s.cpu.load }]} />
          <LiveChart samples={samples} unit=" °C" height={56} series={[{ label: 'Température', get: (s) => (s.cpu.tempC.ok ? s.cpu.tempC.value : null), color: 'var(--amber, #fbbf24)' }]} />
          <LiveChart samples={samples} unit=" GHz" height={56} series={[{ label: 'Fréquence', get: (s) => s.cpu.speedGHz, color: 'var(--green, #4ade80)', fmt: (v) => `${v.toFixed(2)} GHz` }]} />
          <div className="label" style={{ margin: '8px 0 6px' }}>
            Température : <Sensor r={last.cpu.tempC} fmt={(v) => `${v} °C`} />{last.cpu.tempSource && <span title={last.cpu.tempSource}> ⓘ</span>} · Consommation : <Sensor r={last.cpu.powerW} fmt={(v) => `${v} W`} />
          </div>
          <div className="label">Charge par cœur logique</div>
          <div className="grid" style={{ gridTemplateColumns: 'repeat(4, 1fr)', gap: 8, marginTop: 6 }}>
            {last.cpu.perCore.map((c, i) => (
              <div key={i}><div className="label">#{i + 1} · {c}%</div><Bar pct={c} /></div>
            ))}
          </div>
        </Card>

        <Card title="Mémoire vive">
          <div className="stat">{gb(last.mem.usedB)} / {gb(last.mem.totalB)} Go</div>
          <Bar pct={memPct} />
          <LiveChart samples={samples} unit="%" max={100} series={[{ label: 'Utilisée', get: (s) => (s.mem.usedB / s.mem.totalB) * 100 }]} />
          <div className="label">Disponible : {gb(last.mem.availableB)} Go. Applications les plus gourmandes : page Processus.</div>
        </Card>

        <Card title="Carte graphique">
          {last.gpu.ok ? (
            <div className="stack">
              <div>{last.gpu.value.name}</div>
              <div className="stat">{last.gpu.value.load ?? '—'}%</div>
              <LiveChart samples={samples} unit="%" max={100} series={[
                { label: 'Charge', get: (s) => (s.gpu.ok ? s.gpu.value.load : null) },
                { label: 'VRAM', get: (s) => (s.gpu.ok && s.gpu.value.vramUsedMB !== null && s.gpu.value.vramTotalMB ? (s.gpu.value.vramUsedMB / s.gpu.value.vramTotalMB) * 100 : null) },
              ]} />
              <LiveChart samples={samples} unit=" °C" height={56} series={[{ label: 'Température', get: (s) => (s.gpu.ok ? s.gpu.value.tempC : null), color: 'var(--amber, #fbbf24)' }]} />
              <table><tbody>
                <tr><td className="label">Température</td><td>{last.gpu.value.tempC !== null ? `${last.gpu.value.tempC} °C` : 'indisponible'}</td></tr>
                <tr><td className="label">VRAM</td><td>{last.gpu.value.vramUsedMB !== null ? `${last.gpu.value.vramUsedMB} / ${last.gpu.value.vramTotalMB ?? '?'} Mo` : 'indisponible'}</td></tr>
                <tr><td className="label">Puissance</td><td>{last.gpu.value.powerW !== null ? `${last.gpu.value.powerW} W` : 'indisponible'}</td></tr>
                <tr><td className="label">Ventilateur</td><td>{last.gpu.value.fanPct !== null ? `${last.gpu.value.fanPct}%` : 'indisponible'}</td></tr>
                <tr><td className="label">Fréquence cœur</td><td>{last.gpu.value.coreMHz !== null ? `${last.gpu.value.coreMHz} MHz` : 'indisponible'}</td></tr>
              </tbody></table>
            </div>
          ) : <div className="label">{last.gpu.reason}</div>}
        </Card>

        <Card title="Disques et réseau">
          <div className="stack">
            {last.disks.map((d) => (
              <div key={d.mount}>
                <div className="spread"><span>{d.mount} <span className="label">({d.fs})</span></span><span className="label">{gb(d.usedB)} / {gb(d.sizeB)} Go</span></div>
                <Bar pct={d.usePct} hotAt={90} />
              </div>
            ))}
            <LiveChart samples={samples} height={56} series={[
              { label: 'Lecture', get: (s) => (s.diskIO.ok ? s.diskIO.value.readBps / 1_048_576 : null), fmt: (v) => `${v.toFixed(1)} Mo/s` },
              { label: 'Écriture', get: (s) => (s.diskIO.ok ? s.diskIO.value.writeBps / 1_048_576 : null), fmt: (v) => `${v.toFixed(1)} Mo/s` },
            ]} unit=" Mo/s" />
            <LiveChart samples={samples} height={56} series={[
              { label: '↓', get: (s) => (s.net.ok ? s.net.value.rxBps / 1_048_576 : null), fmt: (v) => `${v.toFixed(2)} Mo/s` },
              { label: '↑', get: (s) => (s.net.ok ? s.net.value.txBps / 1_048_576 : null), fmt: (v) => `${v.toFixed(2)} Mo/s` },
            ]} unit=" Mo/s" />
            <div className="label">Débit disque : <Sensor r={last.diskIO} fmt={(v) => `lecture ${mbps(v.readBps)} · écriture ${mbps(v.writeBps)}`} /></div>
            <div className="label">Réseau : <Sensor r={last.net} fmt={(v) => `${v.iface} ↓ ${mbps(v.rxBps)} ↑ ${mbps(v.txBps)}`} /></div>
          </div>
        </Card>
        <Card title="Températures des disques et capteurs" right={last.hw.ok ? <span className="badge ok">lus</span> : <span className="badge unknown">non exposés</span>}>
          {last.hw.ok ? (
            <div className="stack">
              <div>
                <div className="label">Disques</div>
                {last.hw.value.storage.length === 0 && <span className="label">Aucune température de disque exposée.</span>}
                {last.hw.value.storage.map((d) => <div key={d.name} className="kv"><span>{d.name}</span><b>{d.tempC} °C</b></div>)}
              </div>
              <div>
                <div className="label">Ventilateurs</div>
                {last.hw.value.fans.length === 0 && <span className="label">Aucun ventilateur exposé.</span>}
                {last.hw.value.fans.map((f, i) => <div key={`${f.name}${i}`} className="kv"><span>{f.name}</span><b>{f.rpm} tr/min</b></div>)}
              </div>
              <div>
                <div className="label">Carte mère</div>
                {last.hw.value.board.length === 0 && <span className="label">Aucune température exposée.</span>}
                {last.hw.value.board.map((b, i) => <div key={`${b.name}${i}`} className="kv"><span>{b.name}</span><b>{b.tempC} °C</b></div>)}
              </div>
            </div>
          ) : (
            <div className="stack">
              <p className="label" style={{ margin: 0 }}>{last.hw.reason}</p>
              {last.source?.notes.map((n, i) => <p key={i} className="label" style={{ margin: 0 }}>{n}</p>)}
            </div>
          )}
          <details style={{ marginTop: 14 }}>
            <summary className="label" style={{ cursor: 'pointer' }}>Optionnel : LibreHardwareMonitor (températures de cœur, ventilateurs)</summary>
            <p className="label">Windows n’expose pas la température des cœurs ni les ventilateurs sans pilote capteur, et AURADONTCAP n’en installe pas. Si tu utilises déjà LibreHardwareMonitor, ses valeurs sont reprises automatiquement ; sinon rien n’est estimé.</p>
            <LhmLauncher />
          </details>
        </Card>
      </div>
      <p className="note" style={{ marginTop: 16 }}>
        Les valeurs marquées « indisponible » ne sont pas exposées par Windows sans pilote capteur : aucune valeur n’est estimée. Source des mesures : {last.source?.native ? 'collecteur natif Windows' : 'repli systeminformation (collecteur natif indisponible)'}.
      </p>
    </>
  );
}

interface LaunchState { exe: string; auto: boolean; exists: boolean; running: boolean }

/** Lancement automatique de LibreHardwareMonitor en arrière-plan avec AURADONTCAP (UAC demandé par Windows). */
function LhmLauncher() {
  const st = useCall<LaunchState>('mon:lhm:launch:get');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      st.reload();
    }
  };
  const s = st.data;
  return (
    <div className="stack" style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--line)' }}>
      <h3 style={{ margin: 0 }}>Lancement automatique</h3>
      <div className="label">
        {s?.exe ? <>Programme : <span className="mono">{s.exe}</span> {!s.exists && '(introuvable)'}</> : 'Aucun programme choisi.'} · {s?.running ? 'en cours d’exécution' : 'non lancé'}
      </div>
      <div className="row">
        <button className="btn ghost" disabled={busy} onClick={() => run(async () => {
          const p = await call<string | null>('sec:pickPath', { kind: 'file' });
          if (p) await call('mon:lhm:launch:set', { exe: p });
        })}>Choisir LibreHardwareMonitor.exe…</button>
        <button className="btn ghost" disabled={busy || !s?.exists || s.running} onClick={() => run(() => call('mon:lhm:launch:now'))}>Le lancer maintenant</button>
      </div>
      <label className="chk">
        <input type="checkbox" checked={!!s?.auto} disabled={busy || !s?.exists} onChange={(e) => run(() => call('mon:lhm:launch:set', { auto: e.target.checked }))} />
        Lancer LibreHardwareMonitor en arrière-plan avec AURADONTCAP
      </label>
      <p className="label" style={{ margin: 0 }}>Il démarre réduit dans la zone de notification, avec le serveur web local activé. Windows demande la confirmation administrateur (UAC) à chaque démarrage : c’est nécessaire pour lire les capteurs et ce n’est jamais contourné.</p>
      <ErrorNote error={err} />
    </div>
  );
}

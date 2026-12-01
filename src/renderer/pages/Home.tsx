import { useEffect, useMemo, useState } from 'react';
import { call } from '../api';
import type { AgendaEvent, DefenderStatus, Game, ProviderConfig, Task } from '../../shared/types';
import { useChat } from '../chat';
import { useVoice } from '../voice';
import { usable } from '../components/AiSetup';
import { Composer } from '../components/Composer';
import { Graph3D, type GEdge, type GNode } from '../components/Graph3D';
import { Hologram } from '../components/HologramView';
import { Icon } from '../components/Icon';
import { Transcript } from '../components/Transcript';
import { Badge, Bar, Sensor, when } from '../components/ui';
import { LiveChart, type LiveSeries } from '../components/LiveChart';
import type { MetricsSample } from '../../shared/types';
import { useCall, useSamples } from '../hooks';

const fr = (n: number, d = 0) => n.toLocaleString('fr-FR', { maximumFractionDigits: d });
const STATE_LABEL = { idle: 'En attente', thinking: 'Réflexion en cours…', speaking: 'Réponse en cours…', listening: 'À l’écoute…' } as const;

function greeting(): string {
  const h = new Date().getHours();
  return h < 5 ? 'Bonne nuit' : h < 18 ? 'Bonjour' : 'Bonsoir';
}
const userName = (): string => {
  try {
    return (localStorage.getItem('userName') ?? '').trim().slice(0, 40);
  } catch {
    return '';
  }
};

function Kpi({ icon, label, value, unit, sub, samples, get, hot }: { icon: string; label: string; value: string; unit?: string; sub?: React.ReactNode; samples: MetricsSample[]; get: LiveSeries['get']; hot?: boolean }) {
  return (
    <section className="card kpi">
      <div className="k-top"><span>{label}</span><span className="ico"><Icon name={icon} size={15} /></span></div>
      <div className="k-val">{value}{unit && <small>{unit}</small>}</div>
      <div className="k-sub">{sub}</div>
      <div style={hot ? { filter: 'hue-rotate(150deg) saturate(1.6)' } : undefined}><LiveChart samples={samples} compact height={38} max={100} windowSec={60} series={[{ label, get }]} /></div>
    </section>
  );
}

const hoursOf = (ms: number) => (ms >= 3_600_000 ? `${fr(ms / 3_600_000, 1)} h` : `${Math.max(1, Math.round(ms / 60_000))} min`);

export function Home({ go }: { go: (page: string) => void }) {
  const chat = useChat();
  const v = useVoice();
  const { samples, last } = useSamples('home');
  const def = useCall<DefenderStatus>('sec:defender:status');
  const providers = useCall<ProviderConfig[]>('ai:providers:list');
  const tasks = useCall<Task[]>('org:tasks:list');
  const events = useCall<AgendaEvent[]>('org:events:list');
  const games = useCall<{ games: Game[] }>('game:list');
  const active = (providers.data ?? []).filter((p) => usable(p));
  const kb = useCall<{ dir: string; exists: boolean }>('kb:get');
  const [view, setView] = useState<'brain' | 'notes'>(() => {
    try {
      return localStorage.getItem('homeHolo') === 'notes' ? 'notes' : 'brain';
    } catch {
      return 'brain';
    }
  });
  const [graph, setGraph] = useState<{ nodes: GNode[]; edges: GEdge[] } | null>(null);
  const showNotes = view === 'notes' && kb.data?.exists === true;
  useEffect(() => {
    if (showNotes) void call<{ nodes: GNode[]; edges: GEdge[] }>('kb:graph').then(setGraph).catch(() => setGraph(null));
  }, [showNotes]);
  const pickView = (v: 'brain' | 'notes') => {
    setView(v);
    try { localStorage.setItem('homeHolo', v); } catch { /* non mémorisé */ }
  };
  const name = userName();

  const memPct = last ? (last.mem.usedB / last.mem.totalB) * 100 : 0;
  const disk = last?.disks.slice().sort((a, b) => b.usePct - a.usePct)[0];
  const todo = useMemo(
    () =>
      (tasks.data ?? [])
        .filter((t) => t.status !== 'done')
        .sort((a, b) => Number(b.priority === 'high') - Number(a.priority === 'high') || (a.due ?? '9999').localeCompare(b.due ?? '9999'))
        .slice(0, 5),
    [tasks.data],
  );
  const upcoming = useMemo(() => (events.data ?? []).filter((e) => e.start >= Date.now() - 3_600_000).slice(0, 4), [events.data]);
  const recent = useMemo(
    () => (games.data?.games ?? []).filter((g) => g.playMs > 0 || g.lastPlayed).sort((a, b) => (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0)).slice(0, 4),
    [games.data],
  );
  const holo = chat.holo === 'idle' && v.mode !== 'off' ? 'listening' : chat.holo;

  return (
    <div>
      <div className="greet">
        <div>
          <h1>{greeting()}{name ? `, ${name}` : ''}</h1>
          <p>Ton PC en direct, tes tâches et ton assistant, au même endroit.</p>
        </div>
        <div className="row">
          <Badge kind={def.data ? (def.data.realTimeProtection ? 'ok' : 'critical') : 'unknown'}>{def.data ? `Defender : temps réel ${def.data.realTimeProtection ? 'actif' : 'inactif'}` : 'Defender : indisponible'}</Badge>
          <Badge kind={active.length ? 'ok' : 'warning'}>{active.length ? `IA : ${active.map((p) => p.label).join(', ')}` : 'IA non configurée'}</Badge>
        </div>
      </div>

      <div className="dash">
        <div className="dash-main">
          <section className="card hero">
            <div className="hero-top">
              <span className="label" style={{ whiteSpace: 'nowrap' }}>{STATE_LABEL[holo]}</span>
              <div className="row" style={{ flexWrap: 'nowrap', gap: 8 }}>
                {kb.data?.exists && (
                  <div className="seg" role="tablist" aria-label="Contenu de l’hologramme">
                    <button className={!showNotes ? 'on' : ''} onClick={() => pickView('brain')}>Cerveau</button>
                    <button className={showNotes ? 'on' : ''} onClick={() => pickView('notes')}>Mes notes</button>
                  </div>
                )}
                {showNotes && <button className="btn ghost" style={{ whiteSpace: 'nowrap' }} onClick={() => go('vault')}>Coffre</button>}
                <button className="btn ghost" style={{ whiteSpace: 'nowrap' }} onClick={() => go('assistant')}>Agrandir</button>
              </div>
            </div>
            <div
              className={`holo-wrap ${!showNotes ? 'clickable' : ''}`}
              {...(!showNotes ? {
                role: 'button', tabIndex: 0, title: 'Clique sur l’hologramme pour ouvrir tes notes',
                onClick: () => (kb.data?.exists ? pickView('notes') : go('vault')),
                onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') (kb.data?.exists ? pickView('notes') : go('vault')); },
              } : {})}
            >
              {showNotes && graph && graph.nodes.length > 0 ? (
                <div className="holo"><Graph3D nodes={graph.nodes} edges={graph.edges} activeId={null} onOpen={(id) => { try { sessionStorage.setItem('kbOpen', id); } catch { /* ignoré */ } go('vault'); }} /></div>
              ) : (
                <Hologram state={holo} />
              )}
            </div>
            <div className="hero-ctl">
              <button className={`mic ${chat.holo !== 'idle' || v.mode !== 'off' ? 'busy' : ''}`} onClick={() => (v.status?.ready ? v.toggleOnce() : go('voice'))} aria-label="Parler à l’assistant" title={v.status?.ready ? 'Parler (clic pour commencer / arrêter)' : 'Configurer la reconnaissance vocale'}>
                <Icon name="mic" size={24} />
              </button>
              <div className="hero-label">{v.mode !== 'off' ? (v.transcribing ? 'Transcription…' : v.mode === 'wake' ? `J’écoute (« ${v.status?.settings.wakeWord} »)` : 'Je t’écoute…') : STATE_LABEL[chat.holo]}</div>
              <div className="hero-sub">{v.error ?? (v.heard ? `Entendu : « ${v.heard} »` : v.status?.ready ? 'Clique sur le micro et parle, ou écris ci-dessous.' : 'Reconnaissance vocale non configurée : clique sur le micro pour la régler.')}</div>
            </div>
            <div className="hero-body">
              {active.length === 0 && providers.data !== null && (
                <div className="note row" style={{ marginBottom: 10, justifyContent: 'space-between' }}>
                  <span>Aucune IA configurée : en 2 minutes avec Groq (gratuit, dans le cloud).</span>
                  <button className="btn" onClick={() => go('assistant')}>Configurer mon IA</button>
                </div>
              )}
              <Transcript className="compact" />
              <Composer />
            </div>
          </section>
        </div>

        <div className="dash-side">
          <div className="kpis">
            <Kpi icon="cpu" label="Processeur" value={last ? fr(last.cpu.load) : '…'} unit="%" samples={samples} get={(s) => s.cpu.load} hot={(last?.cpu.load ?? 0) >= 85}
              sub={<Sensor r={last?.cpu.tempC} fmt={(t) => `${fr(t)} °C`} />} />
            <Kpi icon="zap" label="Carte graphique" value={last?.gpu.ok && last.gpu.value.load !== null ? fr(last.gpu.value.load) : '—'} unit={last?.gpu.ok && last.gpu.value.load !== null ? '%' : undefined} samples={samples} get={(s) => (s.gpu.ok ? s.gpu.value.load : null)}
              sub={last?.gpu.ok ? `${last.gpu.value.tempC !== null ? `${fr(last.gpu.value.tempC)} °C · ` : ''}${last.gpu.value.vramTotalMB ? `${fr(last.gpu.value.vramUsedMB ?? 0)} / ${fr(last.gpu.value.vramTotalMB)} Mo` : ''}` : <span title={last?.gpu.ok === false ? last.gpu.reason : ''}>indisponible ⓘ</span>} />
            <Kpi icon="memory" label="Mémoire" value={last ? fr(memPct) : '…'} unit="%" samples={samples} get={(s) => (s.mem.usedB / s.mem.totalB) * 100} hot={memPct >= 90}
              sub={last ? `${fr(last.mem.usedB / 2 ** 30, 1)} / ${fr(last.mem.totalB / 2 ** 30, 1)} Go` : ''} />
            <section className="card kpi">
              <div className="k-top"><span>Disque {disk?.mount ?? ''}</span><span className="ico"><Icon name="disk" size={15} /></span></div>
              <div className="k-val">{disk ? fr((disk.sizeB - disk.usedB) / 2 ** 30) : '…'}<small>Go libres</small></div>
              <div className="k-sub">{disk ? `${fr(disk.usePct)} % utilisé` : ''}</div>
              <div style={{ marginTop: 14 }}><Bar pct={disk?.usePct ?? 0} /></div>
            </section>
          </div>

          <section className="card">
            <div className="spread"><h2>Aujourd’hui</h2><button className="linklike" onClick={() => go('tasks')}>Tout voir</button></div>
            {todo.length === 0 && upcoming.length === 0 && <div className="label">Rien de prévu. Ajoute une tâche ou un événement dans Organisation.</div>}
            {todo.map((t) => (
              <div key={t.id} className="row-item">
                <span className={`tag ${t.priority === 'high' ? 'high' : t.status === 'doing' ? 'doing' : ''}`}>{t.status === 'doing' ? 'en cours' : t.priority === 'high' ? 'urgent' : 'à faire'}</span>
                <span className="grow">{t.title}</span>
                {t.due && <span className="when">{new Date(t.due + 'T00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })}</span>}
              </div>
            ))}
            {upcoming.map((e) => (
              <div key={e.id} className="row-item">
                <span className="tag"><Icon name="calendar" size={11} /></span>
                <span className="grow">{e.title}</span>
                <span className="when">{new Date(e.start).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
              </div>
            ))}
          </section>

          <section className="card">
            <h2>Accès rapide</h2>
            <div className="quick">
              {[
                ['shieldcheck', 'Antivirus', 'Analyser le PC', 'antivirus'],
                ['sliders', 'Optimisation', 'Nettoyer et accélérer', 'optim'],
                ['film', 'Clipping', 'Enregistrer / replay', 'clipping'],
                ['gamepad', 'Lanceur', 'Mes jeux', 'launcher'],
              ].map(([ic, t, s, p]) => (
                <button key={p} className="qbtn" onClick={() => go(p!)}><span className="ico"><Icon name={ic!} size={16} /></span><span>{t}<small>{s}</small></span></button>
              ))}
            </div>
          </section>
        </div>
      </div>

      <div className="dash-row3">
        <section className="card hud">
          <div className="spread"><h2>Sécurité</h2><button className="linklike" onClick={() => go('antivirus')}>Ouvrir</button></div>
          {def.loading && <span className="label">Lecture de Defender…</span>}
          {def.error && <p className="label">Microsoft Defender indisponible ici (Windows requis).</p>}
          {def.data && (
            <div className="stack">
              <div className="row">
                <Badge kind={def.data.realTimeProtection ? 'ok' : 'critical'}>Temps réel {def.data.realTimeProtection ? 'actif' : 'inactif'}</Badge>
                <Badge kind={def.data.antivirusEnabled ? 'ok' : 'warning'}>Antivirus {def.data.antivirusEnabled ? 'actif' : 'inactif'}</Badge>
              </div>
              <div className="kv"><span>Dernière analyse rapide</span><b>{when(def.data.lastQuickScan)}</b></div>
              <div className="kv"><span>Signatures</span><b>{def.data.signatureAgeDays ?? '?'} j</b></div>
            </div>
          )}
        </section>
        <section className="card hud">
          <div className="spread"><h2>Températures</h2><button className="linklike" onClick={() => go('monitoring')}>Monitoring</button></div>
          <div className="kv"><span>Processeur</span><b><Sensor r={last?.cpu.tempC} fmt={(t) => `${fr(t)} °C`} /></b></div>
          <div className="kv"><span>Carte graphique</span><b>{last?.gpu.ok && last.gpu.value.tempC !== null ? `${fr(last.gpu.value.tempC)} °C` : <span className="label">indisponible</span>}</b></div>
          {last?.hw.ok && last.hw.value.storage.map((d) => <div key={d.name} className="kv"><span>{d.name}</span><b>{fr(d.tempC)} °C</b></div>)}
          {last && !last.hw.ok && <div className="kv" title={last.hw.reason}><span>Autres capteurs</span><b><button className="linklike" onClick={() => go('monitoring')}>LibreHardwareMonitor requis ⓘ</button></b></div>}
        </section>
        <section className="card hud">
          <div className="spread"><h2>Jeux récents</h2><button className="linklike" onClick={() => go('launcher')}>Lanceur</button></div>
          {recent.length === 0 && <div className="label">Le temps de jeu apparaîtra ici dès que tu auras lancé un jeu détecté.</div>}
          {recent.map((g) => (
            <div key={g.id} className="row-item"><span className="grow">{g.name}</span><span className="when">{hoursOf(g.playMs)}</span></div>
          ))}
        </section>
      </div>
    </div>
  );
}

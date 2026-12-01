import { useState } from 'react';
import type { AutoAction, AutoLogEntry, AutoMetric, AutoRule, AutoTrigger, Game, TaskPriority } from '../../shared/types';
import { call } from '../api';
import { Badge, Card, ErrorNote, PageHead, when } from '../components/ui';
import { useCall } from '../hooks';

const METRICS: Record<AutoMetric, string> = {
  'cpu.load': 'Charge du processeur (%)',
  'cpu.temp': 'Température du processeur (°C)',
  'mem.usedPct': 'Mémoire utilisée (%)',
  'gpu.temp': 'Température de la carte graphique (°C)',
  'gpu.load': 'Charge de la carte graphique (%)',
  'disk.usePct': 'Disque le plus rempli (%)',
};
const DAYS = ['Dim', 'Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam'];

const describeTrigger = (t: AutoTrigger): string =>
  t.type === 'metric' ? `${METRICS[t.metric]} ≥ ${t.threshold}${t.forSec ? ` pendant ${t.forSec} s` : ''}`
  : t.type === 'daily' ? `Chaque ${t.days.map((d) => DAYS[d]).join(', ')} à ${t.time}`
  : t.type === 'interval' ? `Toutes les ${t.everyMin} min`
  : 'Au démarrage de l’application';
const describeAction = (a: AutoAction): string =>
  a.type === 'notify' ? `Notifier « ${a.title} »` : a.type === 'task' ? `Créer la tâche « ${a.title} »` : a.type === 'launch-game' ? `Lancer le jeu ${a.gameId}` : a.type === 'open-url' ? `Ouvrir ${a.url}` : a.type === 'agent' ? `L’IA contrôle le PC : ${a.goal}` : a.type === 'script' ? `Scénario local (sans IA) : ${a.text.split('\n')[0]}…` : `Arrêter « ${a.name} » (avec confirmation)`;

interface Draft {
  id?: string;
  name: string;
  enabled: boolean;
  trigger: AutoTrigger;
  actions: AutoAction[];
  cooldownSec: number;
}
const blank = (): Draft => ({
  name: '', enabled: true, cooldownSec: 300,
  trigger: { type: 'metric', metric: 'cpu.temp', threshold: 85, forSec: 30 },
  actions: [{ type: 'notify', title: 'Alerte AURADONTCAP', body: 'Seuil dépassé' }],
});

export function Automations() {
  const data = useCall<{ rules: AutoRule[]; log: AutoLogEntry[]; sampling: boolean }>('auto:list');
  const games = useCall<{ games: Game[] }>('game:list');
  const caps = useCall<{ message: string | null; ui: { available: boolean } }>('agent:caps');
  const [d, setD] = useState<Draft | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [last, setLast] = useState<AutoLogEntry | null>(null);

  const run = async (fn: () => Promise<unknown>) => {
    setErr(null);
    try {
      await fn();
      data.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };
  const payload = (r: AutoRule | Draft, enabled = r.enabled) => ({ id: r.id, name: r.name, enabled, trigger: r.trigger, actions: r.actions, cooldownSec: r.cooldownSec });
  const setTrigger = (type: AutoTrigger['type']) => {
    if (!d) return;
    const t: AutoTrigger = type === 'metric' ? { type, metric: 'cpu.load', threshold: 90, forSec: 30 } : type === 'daily' ? { type, time: '09:00', days: [1, 2, 3, 4, 5] } : type === 'interval' ? { type, everyMin: 30 } : { type };
    setD({ ...d, trigger: t });
  };
  const setAction = (i: number, a: AutoAction) => d && setD({ ...d, actions: d.actions.map((x, k) => (k === i ? a : x)) });
  const addAction = (type: AutoAction['type']) => {
    if (!d) return;
    const a: AutoAction = type === 'notify' ? { type, title: 'AURADONTCAP', body: '' } : type === 'task' ? { type, title: 'À vérifier', priority: 'normal' } : type === 'launch-game' ? { type, gameId: games.data?.games[0]?.id ?? '' } : type === 'open-url' ? { type, url: '' } : type === 'agent' ? { type, goal: '', maxSteps: 15, allowTyping: false } : type === 'script' ? { type, text: '' } : { type, name: '' };
    setD({ ...d, actions: [...d.actions, a] });
  };

  return (
    <>
      <PageHead title="Automatisations" sub="Un déclencheur, puis des actions choisies dans une liste fermée. Aucune commande ni script libre. Elles ne s’exécutent que pendant que AURADONTCAP est ouvert." />
      <div className="row" style={{ marginBottom: 14 }}>
        <button className="btn" onClick={() => setD(blank())}>Nouvelle automatisation</button>
        {data.data?.sampling && <Badge kind="partial">mesures matérielles actives pour les seuils</Badge>}
      </div>
      <ErrorNote error={err ?? data.error} />
      {d && (
        <Card title={d.id ? 'Modifier' : 'Nouvelle automatisation'}>
          <div className="stack">
            <input value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} placeholder="Nom (ex. Alerte CPU chaud)" maxLength={100} aria-label="Nom" autoFocus />
            <div className="label">QUAND</div>
            <div className="row">
              <select value={d.trigger.type} onChange={(e) => setTrigger(e.target.value as AutoTrigger['type'])} aria-label="Déclencheur">
                <option value="metric">Une mesure dépasse un seuil</option><option value="daily">À heure fixe</option><option value="interval">À intervalle régulier</option><option value="startup">Au démarrage de l’application</option>
              </select>
              {d.trigger.type === 'metric' && (
                <>
                  <select value={d.trigger.metric} onChange={(e) => setD({ ...d, trigger: { ...(d.trigger as Extract<AutoTrigger, { type: 'metric' }>), metric: e.target.value as AutoMetric } })} aria-label="Mesure">
                    {(Object.keys(METRICS) as AutoMetric[]).map((m) => <option key={m} value={m}>{METRICS[m]}</option>)}
                  </select>
                  <label className="lbl">≥ <input type="number" min={1} max={200} value={d.trigger.threshold} style={{ width: 70 }} onChange={(e) => setD({ ...d, trigger: { ...(d.trigger as Extract<AutoTrigger, { type: 'metric' }>), threshold: Number(e.target.value) } })} /></label>
                  <label className="lbl">pendant <input type="number" min={0} max={3600} value={d.trigger.forSec} style={{ width: 70 }} onChange={(e) => setD({ ...d, trigger: { ...(d.trigger as Extract<AutoTrigger, { type: 'metric' }>), forSec: Number(e.target.value) } })} /> s</label>
                </>
              )}
              {d.trigger.type === 'daily' && (
                <>
                  <input type="time" value={d.trigger.time} onChange={(e) => setD({ ...d, trigger: { ...(d.trigger as Extract<AutoTrigger, { type: 'daily' }>), time: e.target.value } })} aria-label="Heure" />
                  {DAYS.map((n, i) => {
                    const t = d.trigger as Extract<AutoTrigger, { type: 'daily' }>;
                    return <label key={n} className="chk"><input type="checkbox" checked={t.days.includes(i)} onChange={(e) => setD({ ...d, trigger: { ...t, days: e.target.checked ? [...t.days, i] : t.days.filter((x) => x !== i) } })} />{n}</label>;
                  })}
                </>
              )}
              {d.trigger.type === 'interval' && <label className="lbl">toutes les <input type="number" min={1} max={10080} value={d.trigger.everyMin} style={{ width: 80 }} onChange={(e) => setD({ ...d, trigger: { type: 'interval', everyMin: Number(e.target.value) } })} /> min</label>}
            </div>
            <div className="label">ALORS</div>
            {d.actions.map((a, i) => (
              <div key={i} className="row">
                <Badge kind="unknown">{a.type === 'notify' ? 'Notification' : a.type === 'task' ? 'Tâche' : a.type === 'launch-game' ? 'Jeu' : a.type === 'open-url' ? 'Lien / Discord' : a.type === 'agent' ? 'IA contrôle le PC' : a.type === 'script' ? 'Scénario local (sans IA)' : 'Arrêter un processus'}</Badge>
                {a.type === 'notify' && (<><input value={a.title} maxLength={100} onChange={(e) => setAction(i, { ...a, title: e.target.value })} placeholder="Titre" aria-label="Titre" /><input value={a.body} maxLength={300} style={{ width: 280 }} onChange={(e) => setAction(i, { ...a, body: e.target.value })} placeholder="Texte" aria-label="Texte" /></>)}
                {a.type === 'task' && (<><input value={a.title} maxLength={300} style={{ width: 280 }} onChange={(e) => setAction(i, { ...a, title: e.target.value })} placeholder="Titre de la tâche" aria-label="Titre de la tâche" /><select value={a.priority} onChange={(e) => setAction(i, { ...a, priority: e.target.value as TaskPriority })} aria-label="Priorité"><option value="low">Basse</option><option value="normal">Normale</option><option value="high">Haute</option></select></>)}
                {a.type === 'launch-game' && (
                  <select value={a.gameId} onChange={(e) => setAction(i, { ...a, gameId: e.target.value })} aria-label="Jeu">
                    {!games.data?.games.length && <option value="">Aucun jeu (voir Lanceur)</option>}
                    {games.data?.games.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                  </select>
                )}
                {a.type === 'open-url' && (<><input value={a.url} maxLength={2000} style={{ width: 360 }} onChange={(e) => setAction(i, { ...a, url: e.target.value })} placeholder="https://… ou discord://-/channels/ID_SERVEUR/ID_SALON" aria-label="Lien" /><span className="label">Page web ou salon Discord (ouvre l’appli Discord).</span></>)}
                {a.type === 'agent' && (
                  <div className="stack" style={{ flex: 1 }}>
                    <textarea rows={2} maxLength={1000} value={a.goal} onChange={(e) => setAction(i, { ...a, goal: e.target.value })} placeholder="Ce que l’IA doit faire sur l’écran, ex. : Dans Discord, rejoins le salon vocal affiché et mets-toi en muet." aria-label="Objectif de l’agent" />
                    <label className="chk"><input type="checkbox" checked={a.allowTyping} onChange={(e) => setAction(i, { ...a, allowTyping: e.target.checked })} />Autoriser la saisie de texte</label>
                    {caps.data?.message && <span className="label" role="status">{caps.data.message} {caps.data.ui.available ? 'L’agent lira alors l’interface des fenêtres (modèle texte) au lieu de l’image.' : ''}</span>}
                    <span className="label">À l’enregistrement, tu autorises une fois ; ensuite elle agit seule (compte à rebours de 10 s, Ctrl+Alt+Q pour arrêter). Il faut qu’AURADONTCAP soit ouvert et le PC allumé et déverrouillé.</span>
                  </div>
                )}
                {a.type === 'script' && (
                  <div className="stack" style={{ flex: 1 }}>
                    <textarea rows={6} maxLength={8000} className="mono" value={a.text} onChange={(e) => setAction(i, { ...a, text: e.target.value })} aria-label="Scénario local"
                      placeholder={'ouvrir discord://-/channels/ID_SERVEUR/ID_SALON\nattendre 5\ncliquer "Rejoindre le salon vocal"\nattendre 2\ncliquer "Couper le micro"\nverifier "Réactiver le micro"'} />
                    <span className="label">Une étape par ligne : ouvrir, attendre, touches, cliquer « nom », verifier « nom ». Les noms sont ceux que Windows lit dans la fenêtre au premier plan. Aucune IA, aucune donnée envoyée. Tu autorises une fois à l’enregistrement ; compte à rebours de 10 s, Ctrl+Alt+Q pour arrêter.</span>
                  </div>
                )}
                {a.type === 'kill-process' && (<><input value={a.name} maxLength={100} onChange={(e) => setAction(i, { ...a, name: e.target.value })} placeholder="Nom exact, ex. chrome.exe" aria-label="Nom du processus" /><span className="label">Confirmation demandée à chaque exécution.</span></>)}
                <button className="btn ghost" onClick={() => setD({ ...d, actions: d.actions.filter((_, k) => k !== i) })}>Retirer</button>
              </div>
            ))}
            <div className="row">
              <button className="btn ghost" onClick={() => addAction('notify')}>+ Notification</button>
              <button className="btn ghost" onClick={() => addAction('task')}>+ Créer une tâche</button>
              <button className="btn ghost" onClick={() => addAction('launch-game')}>+ Lancer un jeu</button>
              <button className="btn ghost" onClick={() => addAction('open-url')}>+ Ouvrir un lien / salon Discord</button>
              <button className="btn ghost" onClick={() => addAction('script')}>+ Scénario local (sans IA)</button>
              <button className="btn ghost" onClick={() => addAction('agent')}>+ L’IA contrôle le PC (agent)</button>
              <button className="btn ghost" onClick={() => addAction('kill-process')}>+ Arrêter un processus</button>
            </div>
            <div className="row">
              <label className="lbl">Délai minimal entre deux exécutions <input type="number" min={0} max={86400} value={d.cooldownSec} style={{ width: 90 }} onChange={(e) => setD({ ...d, cooldownSec: Number(e.target.value) })} /> s</label>
              <span className="label">(au moins 60 s pour un seuil, 300 s si un processus est arrêté)</span>
            </div>
            <div className="row">
              <button className="btn" disabled={!d.name.trim() || d.actions.length === 0} onClick={() => void run(async () => { await call('auto:save', payload(d)); setD(null); })}>Enregistrer</button>
              <button className="btn ghost" onClick={() => setD(null)}>Annuler</button>
            </div>
          </div>
        </Card>
      )}
      {data.data?.rules.length === 0 && !d && <div className="note">Aucune automatisation. Exemple : « quand la température du processeur dépasse 85 °C pendant 30 s → me notifier ».</div>}
      <div className="stack" style={{ marginTop: 14 }}>
        {data.data?.rules.map((r) => (
          <Card key={r.id}>
            <div className="spread" style={{ alignItems: 'flex-start' }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="row"><b>{r.name}</b><Badge kind={r.enabled ? 'ok' : 'unknown'}>{r.enabled ? 'active' : 'désactivée'}</Badge></div>
                <div className="label" style={{ margin: '4px 0' }}>Quand : {describeTrigger(r.trigger)}</div>
                {r.actions.map((a, i) => <div key={i} className="label">→ {describeAction(a)}</div>)}
                <div className="label" style={{ marginTop: 4 }}>{r.runs} exécution(s) · dernière : {when(r.lastRun)}</div>
              </div>
              <div className="row" style={{ flexWrap: 'nowrap' }}>
                <button className="btn ghost" onClick={() => void run(() => call('auto:save', payload(r, !r.enabled)))}>{r.enabled ? 'Désactiver' : 'Activer'}</button>
                <button className="btn ghost" title="Exécute vraiment les actions maintenant" onClick={() => void run(async () => setLast(await call<AutoLogEntry>('auto:run', { id: r.id })))}>Tester</button>
                <button className="btn ghost" onClick={() => setD({ id: r.id, name: r.name, enabled: r.enabled, trigger: r.trigger, actions: r.actions, cooldownSec: r.cooldownSec })}>Modifier</button>
                <button className="btn ghost" onClick={() => { if (window.confirm(`Supprimer « ${r.name} » ?`)) void run(() => call('auto:delete', { id: r.id })); }}>Supprimer</button>
              </div>
            </div>
          </Card>
        ))}
      </div>
      {last && <div className="note" style={{ marginTop: 12 }}>Test de « {last.ruleName} » : {last.ok ? 'terminé' : 'avec erreurs'} — {last.steps.join(' · ')}</div>}
      <div style={{ marginTop: 16 }}>
        <Card title={`Journal d’exécution (${data.data?.log.length ?? 0})`} right={<button className="btn ghost" disabled={!data.data?.log.length} onClick={() => void run(() => call('auto:clearLog'))}>Vider</button>}>
          {data.data?.log.length === 0 && <span className="label">Aucune exécution pour l’instant.</span>}
          <div className="stack">
            {data.data?.log.slice(0, 50).map((l, i) => (
              <div key={i} style={{ borderTop: '1px solid var(--line)', paddingTop: 6 }}>
                <div className="row"><Badge kind={l.ok ? 'ok' : 'critical'}>{l.ok ? 'ok' : 'erreur'}</Badge><b>{l.ruleName}</b><span className="label">{when(l.at)} · {l.cause}</span></div>
                {l.steps.map((s, k) => <div key={k} className="label">· {s}</div>)}
              </div>
            ))}
          </div>
        </Card>
      </div>
    </>
  );
}

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ModuleStatus, ProviderConfig } from '../shared/types';
import { ChatProvider, useChat } from './chat';
import { usable } from './components/AiSetup';
import { Icon } from './components/Icon';
import { useCall } from './hooks';
import { Antivirus } from './pages/Antivirus';
import { Assistant } from './pages/Assistant';
import { Conversations } from './pages/Conversations';
import { Automations } from './pages/Automations';
import { Clipping } from './pages/Clipping';
import { Files } from './pages/Files';
import { Projects } from './pages/Projects';
import { Launcher, Library } from './pages/Launcher';
import { Memory } from './pages/Memory';
import { Agenda } from './pages/Agenda';
import { Notes } from './pages/Notes';
import { Coffre } from './pages/Coffre';
import { Tasks } from './pages/Tasks';
import { Voice } from './pages/Voice';
import { Personalize } from './pages/Personalize';
import { Backups } from './pages/Backups';
import { Maintenance } from './pages/Maintenance';
import { WindowsManager } from './pages/Windows';
import { VoiceProvider } from './voice';
import { Firewall } from './pages/Firewall';
import { Home } from './pages/Home';
import { Logs, Network, Planned, Privacy, Settings, Storage, SystemInfo } from './pages/Misc';
import { Models } from './pages/Models';
import { AgentBar } from './components/AgentBar';
import { Hardware } from './pages/Hardware';
import { Monitoring } from './pages/Monitoring';
import { Processes } from './pages/Processes';
import { Realtime } from './pages/Realtime';

interface Item {
  id: string;
  label: string;
  icon: string;
  module?: string;
  render: (go: (p: string) => void) => ReactNode;
}
interface Group {
  id: string;
  title: string;
  icon: string;
  items: Item[];
}

const planned = (id: string, label: string, icon: string, module: string): Item => ({ id, label, icon, module, render: () => <Planned moduleId={module} title={label} /> });

const NAV: Group[] = [
  { id: 'home', title: 'Accueil', icon: 'home', items: [
    { id: 'home', label: 'Tableau de bord', icon: 'home', module: 'monitoring', render: (go) => <Home go={go} /> },
    { id: 'assistant', label: 'Assistant IA', icon: 'chat', module: 'ai-providers', render: () => <Assistant /> },
  ] },
  { id: 'ai', title: 'Intelligence', icon: 'cpu', items: [
    { id: 'conversations', label: 'Conversations', icon: 'chat', module: 'ai-memory', render: (go) => <Conversations go={go} /> },
    { id: 'models', label: 'Modèles IA', icon: 'cpu', module: 'ai-providers', render: () => <Models /> },
    { id: 'memory', label: 'Mémoire', icon: 'memory', module: 'ai-memory', render: () => <Memory /> },
    { id: 'automations', label: 'Automatisations', icon: 'bolt', module: 'automation', render: () => <Automations /> },
    { id: 'voice', label: 'Assistant vocal', icon: 'mic', module: 'voice', render: () => <Voice /> },
  ] },
  { id: 'security', title: 'Sécurité', icon: 'shield', items: [
    { id: 'antivirus', label: 'Antivirus', icon: 'shieldcheck', module: 'antivirus', render: () => <Antivirus /> },
    { id: 'realtime', label: 'Protection temps réel', icon: 'radar', module: 'antivirus', render: () => <Realtime /> },
    { id: 'firewall', label: 'Pare-feu', icon: 'flame', module: 'antivirus', render: () => <Firewall /> },
    { id: 'privacy', label: 'Confidentialité', icon: 'eye', module: 'ai-providers', render: () => <Privacy /> },
    { id: 'logs', label: 'Journaux', icon: 'scroll', module: 'ai-providers', render: () => <Logs /> },
  ] },
  { id: 'system', title: 'Système', icon: 'activity', items: [
    { id: 'monitoring', label: 'Monitoring', icon: 'activity', module: 'monitoring', render: () => <Monitoring /> },
    { id: 'hardware', label: 'Matériel', icon: 'cpu', module: 'monitoring', render: () => <Hardware /> },
    { id: 'processes', label: 'Processus', icon: 'list', module: 'processes', render: () => <Processes /> },
    { id: 'apps', label: 'Windows (apps, services…)', icon: 'grid', module: 'windows-manager', render: () => <WindowsManager /> },
    { id: 'optim', label: 'Optimisation', icon: 'sliders', module: 'maintenance', render: () => <Maintenance /> },
    { id: 'storage', label: 'Stockage', icon: 'disk', module: 'monitoring', render: () => <Storage /> },
    { id: 'network', label: 'Réseau', icon: 'globe', module: 'windows-manager', render: () => <Network /> },
    { id: 'sysinfo', label: 'Infos système', icon: 'info', module: 'monitoring', render: () => <SystemInfo /> },
  ] },
  { id: 'fun', title: 'Divertissement', icon: 'gamepad', items: [
    { id: 'launcher', label: 'Lanceur', icon: 'gamepad', module: 'launcher', render: () => <Launcher /> },
    { id: 'clipping', label: 'Clipping', icon: 'film', module: 'clipping', render: () => <Clipping /> },
    { id: 'library', label: 'Bibliothèque', icon: 'library', module: 'launcher', render: () => <Library /> },
  ] },
  { id: 'org', title: 'Organisation', icon: 'folder', items: [
    { id: 'projects', label: 'Projets', icon: 'folder', module: 'projects', render: (go) => <Projects go={go} /> },
    { id: 'agenda', label: 'Agenda', icon: 'calendar', module: 'organisation', render: () => <Agenda /> },
    { id: 'tasks', label: 'Tâches', icon: 'tasks', module: 'organisation', render: () => <Tasks /> },
    { id: 'vault', label: 'Coffre de notes', icon: 'library', module: 'knowledge', render: () => <Coffre /> },
    { id: 'notes', label: 'Notes', icon: 'note', module: 'organisation', render: () => <Notes /> },
    { id: 'files', label: 'Fichiers', icon: 'files', module: 'projects', render: () => <Files /> },
  ] },
  { id: 'config', title: 'Configuration', icon: 'gear', items: [
    { id: 'settings', label: 'Paramètres', icon: 'gear', module: 'monitoring', render: () => <Settings /> },
    { id: 'devices', label: 'Périphériques', icon: 'keyboard', module: 'windows-manager', render: () => <WindowsManager initial="devices" /> },
    { id: 'personalize', label: 'Personnalisation', icon: 'palette', module: 'organisation', render: () => <Personalize /> },
    { id: 'backups', label: 'Sauvegardes / disques', icon: 'archive', module: 'maintenance', render: () => <Backups /> },
  ] },
];

const ALL = NAV.flatMap((g) => g.items);
const GROUP_OF = (id: string) => NAV.find((g) => g.items.some((i) => i.id === id));
const DEFAULT_OPEN = ['home', 'ai', 'security', 'system'];

const lsGet = (k: string): string | null => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const lsSet = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    
  }
};

function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="clock">
      <b>{now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</b>
      <span>{now.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })}</span>
    </div>
  );
}

const Logo = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden><path d="M16 4l11 6.5v11L16 28 5 21.5v-11z" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinejoin="round" /><path d="M11.5 20.5l4.5-10 4.5 10M13.3 17h5.4" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>
);


function Palette({ onClose, go }: { onClose: () => void; go: (p: string) => void }) {
  const chat = useChat();
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const norm = (x: string) => x.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const results = useMemo(() => {
    const n = norm(q.trim());
    return ALL.filter((i) => !n || norm(i.label).includes(n) || norm(GROUP_OF(i.id)?.title ?? '').includes(n));
  }, [q]);
  const ask = q.trim().length > 1;
  const total = results.length + (ask ? 1 : 0);
  const run = (k: number) => {
    const item = results[k];
    if (item) go(item.id);
    else if (ask) {
      go('assistant');
      void chat.send(q.trim());
    }
    onClose();
  };
  return (
    <div className="pal-back" onMouseDown={onClose}>
      <div className="pal" role="dialog" aria-label="Palette de commandes" onMouseDown={(e) => e.stopPropagation()}>
        <input
          ref={ref}
          value={q}
          placeholder="Aller à une page ou poser une question à l’IA…"
          onChange={(e) => { setQ(e.target.value); setSel(0); }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose();
            else if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(total - 1, s + 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
            else if (e.key === 'Enter' && total > 0) run(sel);
          }}
        />
        <ul>
          {results.map((i, k) => (
            <li key={i.id} className={sel === k ? 'on' : ''} onMouseEnter={() => setSel(k)} onClick={() => run(k)}>
              <Icon name={i.icon} />{i.label}<small>{GROUP_OF(i.id)?.title}</small>
            </li>
          ))}
          {ask && (
            <li className={sel === results.length ? 'on' : ''} onMouseEnter={() => setSel(results.length)} onClick={() => run(results.length)}>
              <Icon name="chat" />Demander à l’IA : « {q.trim().slice(0, 60)} »<small>envoie ce texte à ton fournisseur IA</small>
            </li>
          )}
          {total === 0 && <li style={{ cursor: 'default' }}>Aucun résultat.</li>}
        </ul>
        <div className="foot"><span>↑↓ naviguer</span><span>↵ ouvrir</span><span>Échap fermer</span></div>
      </div>
    </div>
  );
}

function AiChip({ go }: { go: (p: string) => void }) {
  const providers = useCall<ProviderConfig[]>('ai:providers:list');
  const n = (providers.data ?? []).filter((p) => usable(p)).length;
  if (providers.loading) return null;
  return (
    <button className={`chip ${n > 0 ? 'ok' : 'warn'}`} onClick={() => go(n > 0 ? 'models' : 'assistant')} title={n > 0 ? 'Fournisseurs IA actifs' : 'Aucune IA configurée'}>
      <i />{n > 0 ? `IA : ${n} fournisseur${n > 1 ? 's' : ''}` : 'IA non configurée'}
    </button>
  );
}

export function App() {
  const [page, setPage] = useState('home');
  const [mini, setMini] = useState(() => lsGet('navMini') === '1');
  const [pal, setPal] = useState(false);
  const [open, setOpen] = useState<string[]>(() => {
    try {
      const v = JSON.parse(lsGet('navOpen') ?? 'null') as unknown;
      if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
    } catch {
      /* valeur illisible : défaut */
    }
    return DEFAULT_OPEN;
  });
  const mods = useCall<ModuleStatus[]>('app:modules');
  const state = (m?: string) => mods.data?.find((x) => x.id === m)?.state ?? 'planned';
  const current = ALL.find((i) => i.id === page) ?? ALL[0]!;

  const toggle = (id: string) =>
    setOpen((o) => {
      const next = o.includes(id) ? o.filter((x) => x !== id) : [...o, id];
      lsSet('navOpen', JSON.stringify(next));
      return next;
    });
  const go = (id: string) => {
    setPage(id);
    const g = GROUP_OF(id);
    if (g && !open.includes(g.id)) setOpen((o) => [...o, g.id]);
  };
  useEffect(() => {
    const h = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (ALL.some((i) => i.id === id)) go(id);
    };
    window.addEventListener('aura:navigate', h);
    return () => window.removeEventListener('aura:navigate', h);
  });
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPal((p) => !p);
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  const fit = page === 'assistant' || page === 'vault';
  const grp = GROUP_OF(current.id);

  return (
    <ChatProvider>
      <VoiceProvider>
        <div className="shell">
          <header className="titlebar">
            <div className="tb-brand"><Logo size={15} />AURADONTCAP</div>
            <button className="tb-search" onClick={() => setPal(true)} aria-label="Ouvrir la palette de commandes">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4" /></svg>
              Rechercher ou demander à l’IA…<kbd>Ctrl K</kbd>
            </button>
            <div className="tb-right"><AiChip go={go} /></div>
          </header>
          <div className={`app ${mini ? 'mini' : ''}`}>
            <nav className="side" aria-label="Navigation principale">
              <div className="brand">
                <div className="logo" aria-hidden><Logo size={19} /></div>
                <b>AURADONTCAP<small>Centre de contrôle</small></b>
                <button className="iconbtn" onClick={() => { setMini(!mini); lsSet('navMini', mini ? '0' : '1'); }} aria-label={mini ? 'Étendre le menu' : 'Réduire le menu'} title={mini ? 'Étendre le menu' : 'Réduire le menu'}>
                  <Icon name="sidebar" size={16} />
                </button>
              </div>
              <div className="navscroll">
                {NAV.map((g) => {
                  const isOpen = open.includes(g.id) || mini;
                  const hasActive = g.items.some((i) => i.id === page);
                  return (
                    <div key={g.id} className={`group ${isOpen ? 'open' : ''}`}>
                      <button className={`ghead ${hasActive ? 'has' : ''}`} onClick={() => toggle(g.id)} aria-expanded={isOpen}>
                        <span>{g.title}</span>
                        <span className="chev"><Icon name="chevron" size={14} /></span>
                      </button>
                      {isOpen && g.items.map((i) => (
                        <button key={i.id} className={`nav ${page === i.id ? 'on' : ''}`} onClick={() => go(i.id)} title={`${i.label} — module ${state(i.module) === 'ready' ? 'prêt' : state(i.module) === 'partial' ? 'partiel' : 'à venir'}`}>
                          <Icon name={i.icon} />
                          <span className="lbl">{i.label}</span>
                          <span className={`dot ${state(i.module)}`} />
                        </button>
                      ))}
                    </div>
                  );
                })}
              </div>
              <div className="legend"><span><i className="dot ready" /> prêt</span><span><i className="dot partial" /> partiel</span><span><i className="dot planned" /> à venir</span></div>
              <Clock />
            </nav>
            <div className="stage">
              <div className="crumbs">{grp?.title}<span>›</span><b>{current.label}</b></div>
              <main className={`main ${fit ? 'fit' : ''}`}><AgentBar />{current.render(go)}</main>
            </div>
          </div>
          {pal && <Palette onClose={() => setPal(false)} go={go} />}
        </div>
      </VoiceProvider>
    </ChatProvider>
  );
}

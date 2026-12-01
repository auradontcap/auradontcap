







import { assessScript, checkUrl, MAX_SCRIPT, type ScriptAssessment } from '../shared/scriptGuard';

export type AutoSpec = {
  name: string;
  trigger: { type: 'daily'; time: string; days: number[] } | { type: 'interval'; everyMin: number } | { type: 'startup' };
  actions: ({ type: 'notify'; title: string; body: string } | { type: 'open-url'; url: string } | { type: 'task'; title: string; priority: 'low' | 'normal' | 'high' } | { type: 'agent'; goal: string; maxSteps: number; allowTyping: boolean })[];
};

export type Action =
  | { type: 'open_page'; page: string }
  | { type: 'create_task'; title: string; detail: string; priority: 'low' | 'normal' | 'high'; due: string | null }
  | { type: 'create_note'; title: string; body: string }
  | { type: 'create_event'; title: string; start: number; remindMin: number | null; place: string }
  | { type: 'defender_quick_scan' }
  | { type: 'run_powershell'; script: string; reason: string; assessment: ScriptAssessment }
  | { type: 'open_url'; url: string; reason: string }
  | { type: 'create_automation'; spec: AutoSpec }
  | { type: 'agent_task'; goal: string; maxSteps: number; reason: string };

export interface Proposal {
  key: string;
  action?: Action;
  error?: string;
  raw: string;
}

export const MAX_PROPOSALS = 5;
const BLOCK = /```aura-action\s*\n?([\s\S]*?)```/g;
const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim().length > 0 && v.length <= max ? v.trim() : null);
const optStr = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');

export function validate(o: unknown): { action?: Action; error?: string } {
  if (!o || typeof o !== 'object') return { error: 'Format invalide.' };
  const a = o as Record<string, unknown>;
  switch (a.type) {
    case 'open_page': {
      const page = typeof a.page === 'string' && /^[a-z][a-z0-9-]{1,24}$/.test(a.page) ? a.page : null;
      return page ? { action: { type: 'open_page', page } } : { error: 'Page invalide.' };
    }
    case 'create_task': {
      const title = str(a.title, 300);
      if (!title) return { error: 'Titre de tâche manquant.' };
      const priority = a.priority === 'low' || a.priority === 'high' ? a.priority : 'normal';
      const due = typeof a.due === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(a.due) && !Number.isNaN(Date.parse(a.due)) ? a.due : null;
      return { action: { type: 'create_task', title, detail: optStr(a.detail, 5000), priority, due } };
    }
    case 'create_note': {
      const title = str(a.title, 200);
      return title ? { action: { type: 'create_note', title, body: optStr(a.body, 20000) } } : { error: 'Titre de note manquant.' };
    }
    case 'create_event': {
      const title = str(a.title, 200);
      const start = typeof a.start === 'string' ? Date.parse(a.start) : NaN;
      if (!title) return { error: 'Titre d’événement manquant.' };
      if (Number.isNaN(start)) return { error: 'Date de début invalide (attendu : AAAA-MM-JJTHH:MM).' };
      const r = typeof a.remindMin === 'number' && Number.isInteger(a.remindMin) && a.remindMin >= 0 && a.remindMin <= 10080 ? a.remindMin : null;
      return { action: { type: 'create_event', title, start, remindMin: r, place: optStr(a.place, 200) } };
    }
    case 'defender_quick_scan':
      return { action: { type: 'defender_quick_scan' } };
    case 'run_powershell': {
      const script = typeof a.script === 'string' ? a.script.replace(/\r\n/g, '\n').trim() : '';
      if (!script || script.length > MAX_SCRIPT) return { error: 'Commande vide ou trop longue.' };
      const assessment = assessScript(script);
      return { action: { type: 'run_powershell', script, reason: optStr(a.reason, 300), assessment } };
    }
    case 'open_url': {
      const c = typeof a.url === 'string' ? checkUrl(a.url) : ({ ok: false, reason: 'Lien manquant.' } as const);
      return c.ok ? { action: { type: 'open_url', url: c.url, reason: optStr(a.reason, 300) } } : { error: c.reason };
    }
    case 'create_automation': {
      const name = str(a.name, 100);
      if (!name) return { error: 'Nom d’automatisation manquant.' };
      const t = (a.trigger ?? {}) as Record<string, unknown>;
      let trigger: AutoSpec['trigger'];
      if (t.type === 'daily' && typeof t.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t.time)) {
        const days = Array.isArray(t.days) && t.days.length ? t.days.filter((d): d is number => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6) : [0, 1, 2, 3, 4, 5, 6];
        trigger = { type: 'daily', time: t.time, days: days.length ? [...new Set(days)] : [0, 1, 2, 3, 4, 5, 6] };
      } else if (t.type === 'interval' && typeof t.everyMin === 'number' && Number.isInteger(t.everyMin) && t.everyMin >= 1 && t.everyMin <= 10080) {
        trigger = { type: 'interval', everyMin: t.everyMin };
      } else if (t.type === 'startup') trigger = { type: 'startup' };
      else return { error: 'Déclencheur invalide (daily HH:MM, interval, startup).' };
      const acts: AutoSpec['actions'] = [];
      for (const x of Array.isArray(a.actions) ? a.actions.slice(0, 5) : []) {
        const o = (x ?? {}) as Record<string, unknown>;
        if (o.type === 'open-url' && typeof o.url === 'string') {
          const c = checkUrl(o.url);
          if (!c.ok) return { error: c.reason };
          acts.push({ type: 'open-url', url: c.url });
        } else if (o.type === 'notify' && str(o.title, 100)) acts.push({ type: 'notify', title: str(o.title, 100)!, body: optStr(o.body, 300) });
        else if (o.type === 'task' && str(o.title, 300)) acts.push({ type: 'task', title: str(o.title, 300)!, priority: o.priority === 'low' || o.priority === 'high' ? o.priority : 'normal' });
        else if (o.type === 'agent' && str(o.goal, 1000)) acts.push({ type: 'agent', goal: str(o.goal, 1000)!, maxSteps: typeof o.maxSteps === 'number' && Number.isInteger(o.maxSteps) && o.maxSteps >= 1 && o.maxSteps <= 40 ? o.maxSteps : 15, allowTyping: o.allowTyping === true });
        else return { error: 'Action d’automatisation invalide (open-url, notify, task, agent).' };
      }
      if (!acts.length) return { error: 'Aucune action dans l’automatisation.' };
      return { action: { type: 'create_automation', spec: { name, trigger, actions: acts } } };
    }
    case 'agent_task': {
      const goal = str(a.goal, 1000);
      if (!goal || goal.length < 3) return { error: 'Objectif de l’agent manquant.' };
      const m = typeof a.maxSteps === 'number' && Number.isInteger(a.maxSteps) && a.maxSteps >= 1 && a.maxSteps <= 40 ? a.maxSteps : 20;
      return { action: { type: 'agent_task', goal, maxSteps: m, reason: optStr(a.reason, 300) } };
    }
    default:
      return { error: `Action non autorisée : « ${String(a.type).slice(0, 40)} ».` };
  }
}

/** Sépare le texte affiché des blocs d'actions. Les blocs au-delà de MAX_PROPOSALS sont ignorés. */
export function parseProposals(content: string): { text: string; proposals: Proposal[] } {
  const proposals: Proposal[] = [];
  const text = content.replace(BLOCK, (_m, body: string) => {
    if (proposals.length < MAX_PROPOSALS) {
      const raw = body.trim();
      let v: { action?: Action; error?: string };
      try {
        v = validate(JSON.parse(raw));
      } catch {
        v = { error: 'JSON illisible.' };
      }
      proposals.push({ key: `${proposals.length}:${raw}`, raw, ...v });
    }
    return '';
  });
  return { text: text.trim(), proposals };
}

export const describe = (a: Action): string => {
  switch (a.type) {
    case 'open_page': return `Ouvrir la page « ${a.page} »`;
    case 'create_task': return `Créer la tâche « ${a.title} »${a.due ? ` (échéance ${a.due})` : ''}`;
    case 'create_note': return `Créer la note « ${a.title} »`;
    case 'create_event': return `Créer l’événement « ${a.title} » le ${new Date(a.start).toLocaleString('fr-FR', { dateStyle: 'full', timeStyle: 'short' })}`;
    case 'defender_quick_scan': return 'Lancer une analyse rapide Microsoft Defender';
    case 'run_powershell': return a.reason ? `Exécuter une commande PowerShell — ${a.reason}` : 'Exécuter une commande PowerShell';
    case 'open_url': return a.url.startsWith('discord') || a.url.includes('discord.com') ? `Ouvrir le salon Discord ${a.url.replace(/^.*channels\//, '')}` : `Ouvrir ${a.url}`;
    case 'agent_task': return `Laisser l’IA contrôler le PC (souris/clavier/écran) : ${a.goal}`;
    case 'create_automation': return `Créer l’automatisation « ${a.spec.name} » (${a.spec.trigger.type === 'daily' ? `chaque jour à ${a.spec.trigger.time}` : a.spec.trigger.type === 'interval' ? `toutes les ${a.spec.trigger.everyMin} min` : 'au démarrage'}) : ${a.spec.actions.map((x) => (x.type === 'agent' ? `l’IA contrôle le PC : ${x.goal}` : x.type === 'open-url' ? `ouvrir ${x.url}` : x.type === 'notify' ? `notifier « ${x.title} »` : `tâche « ${x.title} »`)).join(', ')}`;
  }
};

export interface ActionDeps {
  call: <T>(channel: string, payload?: unknown) => Promise<T>;
  navigate: (page: string) => void;
}

export async function runAction(a: Action, d: ActionDeps): Promise<string> {
  switch (a.type) {
    case 'open_page':
      d.navigate(a.page);
      return 'Page ouverte.';
    case 'create_task':
      await d.call('org:tasks:save', { title: a.title, detail: a.detail, status: 'todo', priority: a.priority, due: a.due, project: '' });
      return 'Tâche créée.';
    case 'create_note':
      await d.call('org:notes:save', { title: a.title, body: a.body, tags: ['ia'], pinned: false });
      return 'Note créée.';
    case 'create_event':
      await d.call('org:events:save', { title: a.title, start: a.start, end: null, place: a.place, detail: '', remindMin: a.remindMin });
      return 'Événement créé.';
    case 'defender_quick_scan':
      await d.call('sec:scan:start', { type: 'quick' });
      return 'Analyse rapide lancée.';
    case 'run_powershell': {
      const r = await d.call<{ refused: boolean; exitCode?: number | null; output?: string; timedOut?: boolean; ms?: number }>('assist:exec:run', { script: a.script, reason: a.reason });
      if (r.refused) return 'Refusée dans la confirmation : rien n’a été exécuté.';
      return `${r.output?.trim() || '(aucune sortie)'}\n\n— code de sortie ${r.exitCode ?? '?'}${r.timedOut ? ' · délai de 60 s dépassé, commande arrêtée' : ''} · ${r.ms ?? 0} ms`;
    }
    case 'open_url': {
      const ok = await d.call<boolean>('assist:open:url', { url: a.url, reason: a.reason });
      return ok ? 'Lien ouvert.' : 'Refusé dans la confirmation.';
    }
    case 'agent_task':
      await d.call('agent:start', { goal: a.goal, maxSteps: a.maxSteps });
      return 'Agent lancé : suis-le dans le bandeau en haut de l’appli. Ctrl+Alt+Q l’arrête à tout moment.';
    case 'create_automation':
      await d.call('auto:save', { name: a.spec.name, enabled: true, trigger: a.spec.trigger, actions: a.spec.actions, cooldownSec: 60 });
      return 'Automatisation créée (page Automatisations ; elle s’exécute tant que AURADONTCAP est ouvert).';
  }
}

/** Consigne ajoutée à la conversation quand l'utilisateur active les actions. */
export const ACTIONS_PROMPT = `Tu pilotes le PC Windows 11 de l'utilisateur, mais SOUS SON CONTRÔLE : tu PROPOSES, il voit chaque action en clair (commande exacte) et clique sur « Exécuter », puis une confirmation Windows s'affiche. Tu ne peux rien exécuter toi-même. Pour proposer, ajoute à ta réponse un bloc exact :
\`\`\`aura-action
{"type":"open_url","url":"discord://-/channels/ID_SERVEUR/ID_SALON","reason":"…"}
\`\`\`
Actions disponibles (aucune autre n'existe) :
- run_powershell {script, reason} : commande(s) PowerShell pour TOUT ce qui concerne le PC (fichiers, programmes, services, réseau, paramètres, applications, planificateur de tâches…). Écris un script court, correct, lisible, en français dans "reason". Sans élévation (droits habituels de l'utilisateur) ; si l'action exige l'administrateur, dis-le au lieu d'insister. Préfère lire/vérifier avant de modifier.
- open_url {url, reason?} : ouvre un lien http(s) ou un salon Discord via discord://-/channels/ID_SERVEUR/ID_SALON (ouvre le salon dans l'appli Discord ; rejoindre un vocal automatiquement n'est pas garanti, ne le promets pas).
- create_automation {name, trigger:{type:"daily",time:"HH:MM",days:[0-6]}|{type:"interval",everyMin}|{type:"startup"}, actions:[{type:"open-url",url}|{type:"notify",title,body}|{type:"task",title,priority}|{type:"agent",goal,maxSteps?,allowTyping?}]} : tâche automatique de l'application (ne tourne que quand AURADONTCAP est ouvert ; pour une tâche qui doit tourner appli fermée, propose plutôt un script run_powershell avec Register-ScheduledTask).
- agent_task {goal, reason, maxSteps?} : TU PRENDS LE CONTRÔLE RÉEL DU PC (tu vois l'écran, tu cliques, tu tapes) pour tout ce qui se fait dans une application ou une fenêtre : ouvrir Discord, rejoindre un salon vocal, se mettre muet, remplir un formulaire, etc. Décris l'objectif complet et vérifiable (« Dans Discord, rejoins le salon vocal ouvert puis clique sur le bouton micro pour te mettre en muet, et vérifie que l'icône est barrée »). L'utilisateur confirme, voit un bandeau et peut arrêter à tout moment.
- create_task {title, detail?, priority: low|normal|high, due?: AAAA-MM-JJ}, create_note {title, body}, create_event {title, start: "AAAA-MM-JJTHH:MM", place?, remindMin?}, open_page {page: home, assistant, monitoring, hardware, processes, apps, optim, storage, network, antivirus, launcher, clipping, projects, agenda, tasks, notes, files, models, memory, voice}, defender_quick_scan {}
INTERDIT (refusé automatiquement, ne le propose pas) : désactiver ou modifier Defender ou le pare-feu, formater/partitionner, supprimer massivement des fichiers ou dossiers système/personnels, Invoke-Expression, commandes encodées, comptes utilisateurs. Ne supprime jamais de fichier personnel sans demande explicite. N'invente jamais d'identifiants, de chemins ou de données : demande-les si besoin. Explique en une phrase ce que fait l'action. Au plus 3 actions par réponse. Le code destiné à être lu (exemples, scripts à copier) va dans un bloc \`\`\`langage normal, pas dans aura-action.`;

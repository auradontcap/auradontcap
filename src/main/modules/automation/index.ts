import { parseDeskScript } from '../../../shared/deskScript';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import type { AutoLogEntry, AutoRule, MetricsSample, TaskPriority } from '../../../shared/types';
import type { Registry } from '../../core/registry';
import { JsonStore } from '../../core/store';
import { Engine, isProtectedProcess } from './engine';
import { checkUrl } from '../../../shared/scriptGuard';

export interface AutomationDeps {
  notify: (title: string, body: string) => void;
  addTask: (title: string, priority: TaskPriority) => void;
  launchGame: (id: string) => Promise<void>;
  addSampleListener: (cb: (s: MetricsSample) => void) => () => void;
  subscribe: (id: string) => void;
  unsubscribe: (id: string) => void;
  findProcesses: (name: string) => Promise<{ pid: number; name: string }[]>;
  killPid: (pid: number) => void;
  openUrl: (url: string) => Promise<void>;
  
  runAgent: (o: { goal: string; maxSteps: number; allowTyping: boolean }) => Promise<{ ok: boolean; summary: string }>;
  
  runScript: (text: string) => Promise<{ ok: boolean; summary: string }>;
  
  tickMs?: number;
  startupDelayMs?: number;
}

const MAX_RULES = 100;
const MAX_LOG = 200;

const metric = z.enum(['cpu.load', 'cpu.temp', 'mem.usedPct', 'gpu.temp', 'gpu.load', 'disk.usePct']);
const trigger = z.discriminatedUnion('type', [
  z.object({ type: z.literal('metric'), metric, threshold: z.number().min(1).max(200), forSec: z.number().int().min(0).max(3600) }),
  z.object({ type: z.literal('daily'), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), days: z.array(z.number().int().min(0).max(6)).min(1).max(7) }),
  z.object({ type: z.literal('interval'), everyMin: z.number().int().min(1).max(10_080) }),
  z.object({ type: z.literal('startup') }),
]);
const action = z.discriminatedUnion('type', [
  z.object({ type: z.literal('notify'), title: z.string().trim().min(1).max(100), body: z.string().max(300) }),
  z.object({ type: z.literal('task'), title: z.string().trim().min(1).max(300), priority: z.enum(['low', 'normal', 'high']) }),
  z.object({ type: z.literal('launch-game'), gameId: z.string().min(1).max(200) }),
  z.object({ type: z.literal('open-url'), url: z.string().max(2000).refine((u) => checkUrl(u).ok, 'Lien non autorisé (http(s) ou salon Discord uniquement).') }),
  z.object({ type: z.literal('script'), text: z.string().trim().min(3).max(8000).refine((t) => parseDeskScript(t).ok, 'Scénario invalide') }),
  z.object({ type: z.literal('agent'), goal: z.string().trim().min(3).max(1000), maxSteps: z.number().int().min(1).max(40).default(15), allowTyping: z.boolean().default(false) }),
  z.object({ type: z.literal('kill-process'), name: z.string().trim().min(1).max(100).regex(/^[\w .()+-]+$/, 'Nom de processus invalide') }),
]);
const ruleIn = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(1).max(100),
  enabled: z.boolean(),
  trigger,
  actions: z.array(action).min(1).max(8),
  cooldownSec: z.number().int().min(0).max(86_400),
});

interface State {
  rules: AutoRule[];
  log: AutoLogEntry[];
}






export function registerAutomationModule(reg: Registry, deps: AutomationDeps): void {
  const { logger, confirm, paths } = reg.services;
  const store = new JsonStore<State>(join(paths.data, 'automations.json'), { rules: [], log: [] });
  const engine = new Engine(Date.now());
  const rules = () => store.get().rules;

  async function execute(rule: AutoRule, cause: string): Promise<AutoLogEntry> {
    const steps: string[] = [];
    let ok = true;
    for (const a of rule.actions) {
      try {
        if (a.type === 'notify') {
          deps.notify(a.title, a.body);
          steps.push(`Notification : ${a.title}`);
        } else if (a.type === 'task') {
          deps.addTask(a.title, a.priority);
          steps.push(`Tâche créée : ${a.title}`);
        } else if (a.type === 'open-url') {
          const c = checkUrl(a.url);
          if (!c.ok) throw new Error(c.reason);
          await deps.openUrl(c.url);
          steps.push(`Lien ouvert : ${c.url}`);
        } else if (a.type === 'script') {
          const r = await deps.runScript(a.text);
          steps.push(`Scénario local : ${r.ok ? 'réussi' : 'non abouti'} — ${r.summary}`);
          if (!r.ok) ok = false;
        } else if (a.type === 'agent') {
          const r = await deps.runAgent({ goal: a.goal, maxSteps: a.maxSteps, allowTyping: a.allowTyping });
          steps.push(`Agent : ${r.ok ? 'réussi' : 'non abouti'} — ${r.summary}`);
          if (!r.ok) ok = false;
        } else if (a.type === 'launch-game') {
          await deps.launchGame(a.gameId);
          steps.push(`Jeu lancé : ${a.gameId}`);
        } else {
          if (isProtectedProcess(a.name)) throw new Error(`« ${a.name} » est un processus protégé : action refusée.`);
          const found = await deps.findProcesses(a.name);
          if (found.length === 0) {
            steps.push(`Aucun processus « ${a.name} » en cours`);
            continue;
          }
          const yes = await confirm({
            title: 'Automatisation : arrêter un processus',
            message: `L’automatisation « ${rule.name} » veut arrêter « ${a.name} » (${found.length} processus).`,
            detail: `Déclenchée par : ${cause}\nLes données non enregistrées de ce programme peuvent être perdues.`,
            danger: true,
          });
          if (!yes) {
            steps.push(`Arrêt de « ${a.name} » refusé par l’utilisateur`);
            continue;
          }
          for (const p of found) deps.killPid(p.pid);
          logger.audit('automation', `Processus arrêté par « ${rule.name} » : ${a.name} ×${found.length}`);
          steps.push(`Processus arrêté : ${a.name} ×${found.length}`);
        }
      } catch (e) {
        ok = false;
        steps.push(`Échec : ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    const entry: AutoLogEntry = { at: Date.now(), ruleId: rule.id, ruleName: rule.name, cause, ok, steps };
    store.update((d) => {
      const r = d.rules.find((x) => x.id === rule.id);
      if (r) {
        r.lastRun = entry.at;
        r.runs++;
      }
      d.log.push(entry);
      if (d.log.length > MAX_LOG) d.log.splice(0, d.log.length - MAX_LOG);
    });
    logger.info('automation', `« ${rule.name} » exécutée (${cause}) : ${ok ? 'ok' : 'avec erreurs'}`);
    return entry;
  }

  const fire = (list: AutoRule[], cause: (r: AutoRule) => string) => {
    for (const r of list) void execute(r, cause(r)).catch((e: unknown) => logger.error('automation', String(e)));
  };

  /** L'échantillonnage matériel ne tourne que si au moins une règle à seuil est active. */
  let sampling = false;
  const syncSampling = () => {
    const need = rules().some((r) => r.enabled && r.trigger.type === 'metric');
    if (need && !sampling) deps.subscribe('automation');
    if (!need && sampling) deps.unsubscribe('automation');
    sampling = need;
  };

  const off = deps.addSampleListener((s) =>
    fire(engine.onSample(rules(), s), (r) => (r.trigger.type === 'metric' ? `${r.trigger.metric} ≥ ${r.trigger.threshold}` : 'mesure')),
  );
  const tick = setInterval(() => fire(engine.onTick(rules(), new Date()), (r) => (r.trigger.type === 'daily' ? `horaire ${r.trigger.time}` : 'intervalle')), deps.tickMs ?? 20_000);
  const boot = setTimeout(() => fire(engine.onStartup(rules(), Date.now()), () => 'démarrage de l’application'), deps.startupDelayMs ?? 5000);
  tick.unref?.();
  boot.unref?.();
  syncSampling();
  reg.onDispose(() => {
    off();
    clearInterval(tick);
    clearTimeout(boot);
    if (sampling) deps.unsubscribe('automation');
  });

  reg.handle('auto:list', null, () => ({ rules: rules(), log: [...store.get().log].reverse(), sampling }));

  reg.handle('auto:save', ruleIn, async (i) => {
    const agents = i.actions.filter((a): a is Extract<typeof a, { type: 'agent' }> => a.type === 'agent');
    if (agents.length) {
      // Accord donné une fois, ici : à chaque déclenchement l'agent agira sans redemander (compte à rebours annulable + Ctrl+Alt+Q).
      const yes = await confirm({
        title: 'Autoriser cette automatisation à contrôler ton PC ?',
        message: `« ${i.name} » : à chaque déclenchement, l’IA prendra le contrôle de la souris et du clavier.`,
        detail: `${agents.map((a) => `• ${a.goal}${a.allowTyping ? ' (saisie de texte autorisée)' : ' (sans saisie de texte)'}`).join('\n')}\n\nElle verra ton écran (captures envoyées au fournisseur d’IA choisi) et agira SANS te redemander, après un compte à rebours de 10 s annulable. Arrêt d’urgence : Ctrl+Alt+Q. Elle ne tourne que si AURADONTCAP est ouvert et le PC allumé et déverrouillé. Jamais piloté : terminaux, Sécurité Windows, registre, mots de passe.`,
        danger: true,
      });
      if (!yes) throw new Error('Automatisation refusée : le contrôle du PC n’a pas été autorisé.');
      logger.audit('automation', `Contrôle du PC autorisé pour « ${i.name} » : ${agents.map((a) => a.goal).join(' | ')}`);
    }
    const scripts = i.actions.filter((a): a is Extract<typeof a, { type: 'script' }> => a.type === 'script');
    if (scripts.length) {
      const yes = await confirm({
        title: 'Autoriser ce scénario local à contrôler ton PC ?',
        message: `« ${i.name} » : à chaque déclenchement, ces étapes seront exécutées sans IA, avec la souris et le clavier.`,
        detail: `${scripts.map((a) => a.text.trim().slice(0, 500)).join('\n---\n')}\n\nAucune donnée n’est envoyée à un fournisseur d’IA. Compte à rebours de 10 s annulable, arrêt d’urgence Ctrl+Alt+Q. Jamais piloté : terminaux, Sécurité Windows, registre, mots de passe.`,
        danger: true,
      });
      if (!yes) throw new Error('Automatisation refusée : le scénario n’a pas été autorisé.');
      logger.audit('automation', `Scénario local autorisé pour « ${i.name} »`);
    }
    for (const a of i.actions) if (a.type === 'kill-process' && isProtectedProcess(a.name)) throw new Error(`« ${a.name} » est un processus protégé (système, Defender ou AURADONTCAP) : il ne peut pas être ciblé.`);
    let out!: AutoRule;
    store.update((d) => {
      const ex = i.id ? d.rules.find((r) => r.id === i.id) : undefined;
      if (ex) {
        Object.assign(ex, { name: i.name, enabled: i.enabled, trigger: i.trigger, actions: i.actions, cooldownSec: i.cooldownSec });
        out = ex;
      } else {
        if (d.rules.length >= MAX_RULES) throw new Error(`Limite de ${MAX_RULES} automatisations atteinte.`);
        out = { id: randomUUID(), name: i.name, enabled: i.enabled, trigger: i.trigger, actions: i.actions, cooldownSec: i.cooldownSec, createdAt: Date.now(), lastRun: null, runs: 0 };
        d.rules.push(out);
      }
    });
    syncSampling();
    logger.audit('automation', `Automatisation ${i.id ? 'modifiée' : 'créée'} : ${i.name}`);
    return out;
  });

  reg.handle('auto:delete', z.object({ id: z.string() }), ({ id }) => {
    store.update((d) => void (d.rules = d.rules.filter((r) => r.id !== id)));
    syncSampling();
    return true;
  });

  // Test manuel : exécute vraiment les actions (les actions sensibles demandent toujours confirmation).
  reg.handle('auto:run', z.object({ id: z.string() }), async ({ id }) => {
    const r = rules().find((x) => x.id === id);
    if (!r) throw new Error('Automatisation introuvable.');
    engine.markRun(id, Date.now());
    return execute(r, 'test manuel');
  });

  reg.handle('auto:clearLog', null, () => {
    store.update((d) => void (d.log = []));
    return true;
  });
}

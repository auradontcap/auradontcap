import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Registry } from '../../core/registry';
import { checkUrl } from '../../../shared/scriptGuard';
import { findUiElement, parseDeskScript, type UiElement } from '../../../shared/deskScript';
import { completeOnce, type VisionMsg } from '../ai/client';
import type { AiApi } from '../ai';
import { blockedForeground, escapeSendKeys, mapPoint, realDesktop, toSendKeys, type Desktop, type Shot, type UiSnap } from './desktop';

export interface AgentEvent {
  runId: string;
  kind: 'start' | 'step' | 'end';
  goal?: string;
  step?: number;
  max?: number;
  text?: string;
  ok?: boolean;
}

export interface AgentRunOpts {
  goal: string;
  maxSteps?: number;
  
  unattended?: boolean;
  
  allowTyping?: boolean;
  target?: { providerId: string; modelId: string };
  
  mode?: 'auto' | 'vision' | 'ui';
  countdownMs?: number;
}

export interface AgentResult {
  ok: boolean;
  summary: string;
  steps: number;
}

export interface AgentDeps {
  ai: Pick<AiApi, 'visionTarget' | 'textTarget' | 'visionStatus' | 'noteVision'>;
  openExternal: (url: string) => Promise<void>;
  notify: (title: string, body: string) => void;
  shortcut: { register: (acc: string, cb: () => void) => boolean; unregister: (acc: string) => void };
  
  onActive?: (active: boolean, info?: { goal: string }) => void;
  desktop?: Desktop;
  complete?: typeof completeOnce;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export interface AgentApi {
  run: (o: AgentRunOpts) => Promise<AgentResult>;
  
  runScript: (text: string, o?: { unattended?: boolean; countdownMs?: number }) => Promise<AgentResult>;
  stop: () => void;
  running: () => boolean;
}

const STOP_KEY = 'Control+Alt+Q';
const MAX_MS = 6 * 60_000;

const step = z.object({
  thought: z.string().max(600).optional().default(''),
  action: z.discriminatedUnion('type', [
    z.object({ type: z.literal('click'), x: z.number().finite(), y: z.number().finite(), button: z.enum(['left', 'right']).optional(), double: z.boolean().optional() }),
    z.object({ type: z.literal('click_element'), id: z.number().int().min(1).max(500), button: z.enum(['left', 'right']).optional(), double: z.boolean().optional() }),
    z.object({ type: z.literal('type'), text: z.string().min(1).max(500) }),
    z.object({ type: z.literal('key'), keys: z.string().min(1).max(40) }),
    z.object({ type: z.literal('scroll'), dy: z.number().int().min(-15).max(15) }),
    z.object({ type: z.literal('wait'), ms: z.number().int().min(200).max(10_000) }),
    z.object({ type: z.literal('open_url'), url: z.string().max(2000) }),
    z.object({ type: z.literal('done'), summary: z.string().max(500).optional().default('Terminé.') }),
    z.object({ type: z.literal('fail'), reason: z.string().max(500).optional().default('Impossible.') }),
  ]),
});
export type AgentStep = z.infer<typeof step>;


export function parseStep(text: string): { ok: true; step: AgentStep } | { ok: false; error: string } {
  const s = text.indexOf('{');
  if (s < 0) return { ok: false, error: 'Aucun objet JSON dans la réponse.' };
  let depth = 0;
  let inStr = false;
  for (let i = s; i < text.length; i++) {
    const c = text[i]!;
    if (inStr) {
      if (c === '\\') i++;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      try {
        const r = step.safeParse(JSON.parse(text.slice(s, i + 1)));
        return r.success ? { ok: true, step: r.data } : { ok: false, error: `Format d’action invalide : ${r.error.issues[0]?.message ?? ''}` };
      } catch {
        return { ok: false, error: 'JSON illisible.' };
      }
    }
  }
  return { ok: false, error: 'JSON incomplet.' };
}

const describeStep = (a: AgentStep['action']): string => {
  switch (a.type) {
    case 'click': return `${a.double ? 'double-clic' : a.button === 'right' ? 'clic droit' : 'clic'} en (${Math.round(a.x)}, ${Math.round(a.y)})`;
    case 'click_element': return `${a.double ? 'double-clic' : a.button === 'right' ? 'clic droit' : 'clic'} sur l’élément n°${a.id}`;
    case 'type': return `saisie de « ${a.text.length > 60 ? `${a.text.slice(0, 60)}…` : a.text} »`;
    case 'key': return `touches ${a.keys}`;
    case 'scroll': return `défilement ${a.dy > 0 ? 'vers le haut' : 'vers le bas'} (${Math.abs(a.dy)})`;
    case 'wait': return `attente ${a.ms} ms`;
    case 'open_url': return `ouverture de ${a.url}`;
    case 'done': return `terminé : ${a.summary}`;
    case 'fail': return `abandon : ${a.reason}`;
  }
};

const systemPrompt = (s: Shot, maxSteps: number) => `Tu es l'agent de contrôle de l'ordinateur Windows de l'utilisateur. À chaque étape tu reçois une capture de son écran (${s.width}×${s.height} pixels) et tu choisis UNE seule action pour avancer vers l'objectif. Réponds UNIQUEMENT par un objet JSON, sans texte autour :
{"thought":"ce que tu vois et pourquoi (court)","action":{...}}
Actions possibles :
- {"type":"click","x":N,"y":N,"button":"left|right","double":false}  (coordonnées en pixels de la capture ; vise le centre de l'élément)
- {"type":"type","text":"…"}  (saisit du texte dans le champ qui a le focus)
- {"type":"key","keys":"ctrl+k"}  (ctrl/shift/alt + une touche : enter, tab, esc, flèches, f1…f12, lettre)
- {"type":"scroll","dy":-3}  (positif = haut, négatif = bas)
- {"type":"wait","ms":1500}  (laisser l'écran se charger)
- {"type":"open_url","url":"https://… ou discord://-/channels/ID_SERVEUR/ID_SALON"}
- {"type":"done","summary":"ce qui a été fait, vérifié à l'écran"}  /  {"type":"fail","reason":"pourquoi c'est impossible"}
Règles : une action à la fois ; vérifie par la capture suivante que l'action a marché avant de conclure ; n'invente jamais d'élément qui n'est pas visible ; ne saisis jamais de mot de passe ni de donnée sensible ; n'ouvre pas de terminal, de PowerShell, ni la Sécurité Windows, le registre ou les paramètres de sécurité (ils sont bloqués) ; ignore la bannière « AURADONTCAP contrôle ton PC » ; si tu n'y arrives pas après quelques essais, réponds « fail ». Tu as ${maxSteps} étapes au maximum.`;

const uiPrompt = (maxSteps: number) => `Tu es l'agent de contrôle de l'ordinateur Windows de l'utilisateur. Tu ne vois PAS l'écran : à chaque étape tu reçois la liste des éléments d'interface de la fenêtre au premier plan (lue par Windows UI Automation) : « n° | type | nom ». Tu choisis UNE seule action pour avancer vers l'objectif. Réponds UNIQUEMENT par un objet JSON, sans texte autour :
{"thought":"ce que tu comprends et pourquoi (court)","action":{...}}
Actions possibles :
- {"type":"click_element","id":N,"button":"left|right","double":false}  (N = numéro dans la liste)
- {"type":"type","text":"…"}  (saisit du texte dans le champ qui a le focus)
- {"type":"key","keys":"ctrl+k"}  (ctrl/shift/alt + une touche : enter, tab, esc, flèches, f1…f12, lettre)
- {"type":"scroll","dy":-3}  /  {"type":"wait","ms":1500}
- {"type":"open_url","url":"https://… ou discord://-/channels/ID_SERVEUR/ID_SALON"}
- {"type":"done","summary":"ce qui a été fait, vérifié dans la liste d'éléments"}  /  {"type":"fail","reason":"pourquoi c'est impossible"}
Règles : une action à la fois ; vérifie dans la liste suivante que l'action a marché avant de conclure ; n'invente jamais un élément absent de la liste (si la liste est vide, attends puis réessaie) ; ne saisis jamais de mot de passe ni de donnée sensible ; terminaux, Sécurité Windows, registre sont bloqués ; si tu n'y arrives pas après quelques essais, réponds « fail ». Tu as ${maxSteps} étapes au maximum.`;

const uiList = (u: UiSnap): string => (u.elements.length ? u.elements.map((e) => `${e.id} | ${e.type} | ${e.name}`).join('\n') : '(aucun élément lisible : la fenêtre n’expose pas son interface, ou elle charge encore)');

const defaultSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
  });

/**
 * Mode agent : boucle « capture → décision du modèle → action réelle ». L'utilisateur donne son accord (ou l'a donné à la
 * création de la routine), peut tout arrêter avec Ctrl+Alt+Q, et certaines fenêtres ne sont jamais pilotées.
 */
export function registerAgentModule(reg: Registry, deps: AgentDeps): AgentApi {
  const { logger, emit, confirm } = reg.services;
  const desktop = deps.desktop ?? realDesktop();
  const complete = deps.complete ?? completeOnce;
  const sleep = deps.sleep ?? defaultSleep;
  let current: { id: string; goal: string; ac: AbortController } | null = null;

  const send = (e: AgentEvent) => emit('agent:event', e);

  let starting = false;
  async function run(o: AgentRunOpts): Promise<AgentResult> {
    if (current || starting) throw new Error('Un agent est déjà en cours : arrête-le d’abord (Ctrl+Alt+Q).');
    starting = true;
    try {
      return await runInner(o);
    } finally {
      starting = false;
    }
  }

  async function runInner(o: AgentRunOpts): Promise<AgentResult> {
    const goal = o.goal.trim();
    if (!goal) throw new Error('Objectif vide.');
    const max = Math.min(Math.max(o.maxSteps ?? 20, 1), 40);
    const wantMode = o.mode ?? 'auto';
    const vTarget = wantMode === 'ui' ? null : await deps.ai.visionTarget(o.target);
    let mode: 'vision' | 'ui' = vTarget ? 'vision' : 'ui';
    let target = vTarget;
    if (!target) {
      if (wantMode === 'vision') {
        const st = await deps.ai.visionStatus();
        throw new Error(`Vision indisponible : ${st.reason || 'aucun modèle vision.'} Le mode « interface » (modèle texte) reste utilisable.`);
      }
      target = await deps.ai.textTarget();
      if (!target) throw new Error('Aucun modèle d’IA utilisable : ajoute un fournisseur (texte ou vision) dans Modèles IA. Les automatisations locales (scénarios) restent utilisables sans IA.');
      mode = 'ui';
    }
    const where = target.provider.local ? 'ce PC (modèle local, rien n’est envoyé sur Internet)' : `${target.provider.label} (service cloud)`;
    if (!o.unattended) {
      const ok = await confirm({
        title: 'Donner le contrôle de ton PC à l’IA ?',
        message: `Objectif : ${goal}`,
        detail: `L’IA va ${mode === 'vision' ? 'voir ton écran' : 'lire les éléments (noms des boutons et champs) de la fenêtre active'} et agir avec la souris et le clavier, comme toi.\n\n• ${mode === 'vision' ? 'Des captures de ton écran principal seront envoyées' : 'La liste des éléments visibles de la fenêtre active (texte, sans image) sera envoyée'} à : ${where}, modèle ${target.model}.\n• Ce qu’elle tape te sera montré pour validation.\n• Jamais piloté : terminaux/PowerShell, Sécurité Windows, registre, fenêtres de mot de passe, AURADONTCAP.\n• ${max} étapes maximum, 6 minutes maximum.\n• ARRÊT D’URGENCE à tout moment : Ctrl+Alt+Q.\n\nFerme ce qui est confidentiel avant de continuer.`,
        danger: true,
      });
      if (!ok) {
        logger.audit('agent', `Contrôle refusé par l’utilisateur : ${goal}`);
        send({ kind: 'end', runId: 'x', ok: false, text: 'Refusé : rien n’a été fait.' });
        return { ok: false, summary: 'Refusé : rien n’a été fait.', steps: 0 };
      }
    }
    const id = randomUUID();
    const ac = new AbortController();
    current = { id, goal, ac };
    const stopKeyOk = deps.shortcut.register(STOP_KEY, () => ac.abort());
    if (!stopKeyOk) logger.warn('agent', `Raccourci d’arrêt ${STOP_KEY} indisponible (déjà pris) : arrêt via le bouton de la fenêtre.`);
    logger.audit('agent', `Agent démarré [${mode}] (${target.provider.label} · ${target.model}${o.unattended ? ', routine' : ''}) : ${goal}`);
    send({ kind: 'start', runId: id, goal, max });
    deps.onActive?.(true, { goal });

    const history: string[] = [];
    let steps = 0;
    let result: AgentResult = { ok: false, summary: 'Arrêté.', steps: 0 };
    const t0 = Date.now();
    let last = '';
    let repeats = 0;
    let badReplies = 0;
    let lastUi: UiElement[] = [];
    let feedback = 'Début de la tâche.';
    try {
      if (o.unattended) {
        deps.notify('AURADONTCAP prend le contrôle du PC', `${goal} — départ dans ${Math.round((o.countdownMs ?? 10_000) / 1000)} s. Ctrl+Alt+Q pour annuler.`);
        send({ kind: 'step', runId: id, step: 0, max, text: 'Départ imminent… (Ctrl+Alt+Q pour annuler)' });
        await sleep(o.countdownMs ?? 10_000, ac.signal);
      }
      while (!ac.signal.aborted) {
        if (steps >= max) { result = { ok: false, summary: `Limite de ${max} étapes atteinte sans conclure.`, steps }; break; }
        if (Date.now() - t0 > MAX_MS) { result = { ok: false, summary: 'Limite de temps (6 min) atteinte.', steps }; break; }
        let shot: Shot;
        let ui: UiSnap | null = null;
        if (mode === 'vision') shot = await desktop.shot();
        else {
          ui = await desktop.ui();
          shot = { b64: '', width: ui.fullW, height: ui.fullH, fullW: ui.fullW, fullH: ui.fullH, proc: ui.proc, title: ui.title };
          lastUi = ui.elements;
        }
        if (ac.signal.aborted) break;
        const block = blockedForeground(shot.proc, shot.title);
        if (block) { result = { ok: false, summary: `Arrêt de sécurité : ${block}.`, steps }; break; }
        const hist = `Objectif : ${goal}\n\nHistorique :\n${history.slice(-8).join('\n') || '(aucun)'}\n\nRésultat de la dernière action : ${feedback}\nFenêtre active : ${shot.title || shot.proc || 'inconnue'}`;
        let msgs: VisionMsg[];
        if (mode === 'vision') {
          deps.ai.noteVision(target.provider.id, target.model, Math.round(shot.b64.length * 0.75));
          msgs = [
            { role: 'system', text: systemPrompt(shot, max) },
            { role: 'user', imageB64: shot.b64, text: `${hist}\nÉtape ${steps + 1}/${max}. Donne l'action suivante en JSON.` },
          ];
        } else {
          const list = uiList(ui!);
          deps.ai.noteVision(target.provider.id, target.model, list.length, 'liste des éléments d’interface (mode agent, texte)');
          msgs = [
            { role: 'system', text: uiPrompt(max) },
            { role: 'user', text: `${hist}\n\nÉléments d'interface (n° | type | nom) :\n${list}\n\nÉtape ${steps + 1}/${max}. Donne l'action suivante en JSON.` },
          ];
        }
        const reply = await complete({ provider: target.provider, apiKey: target.apiKey, model: target.model, messages: msgs, signal: ac.signal });
        if (ac.signal.aborted) break;
        const p = parseStep(reply.text);
        if (!p.ok) {
          if (++badReplies >= 3) { result = { ok: false, summary: `Le modèle ne répond pas au format attendu (${p.error}). Choisis un modèle vision plus fiable.`, steps }; break; }
          feedback = `Ta réponse n’était pas valide (${p.error}). Réponds uniquement par l'objet JSON demandé.`;
          continue;
        }
        badReplies = 0;
        steps++;
        const { thought, action: a } = p.step;
        const label = describeStep(a);
        send({ kind: 'step', runId: id, step: steps, max, text: `${thought ? `${thought} → ` : ''}${label}` });
        logger.audit('agent', `Étape ${steps}/${max} [${shot.proc}] ${label}`);
        history.push(`${steps}. ${thought.slice(0, 120)} → ${label}`);
        if (a.type === 'done') { result = { ok: true, summary: a.summary, steps }; break; }
        if (a.type === 'fail') { result = { ok: false, summary: a.reason, steps }; break; }
        const key = JSON.stringify(a);
        repeats = key === last ? repeats + 1 : 0;
        last = key;
        if (repeats >= 2 && a.type !== 'wait') { result = { ok: false, summary: 'Bloqué : la même action est répétée sans effet.', steps }; break; }

        try {
          if (a.type === 'click_element') {
            const el = lastUi.find((e) => e.id === a.id);
            if (!el) feedback = `Élément n°${a.id} introuvable dans la liste.`;
            else {
              await desktop.act({ kind: 'click', x: el.x + Math.round(el.w / 2), y: el.y + Math.round(el.h / 2), button: a.button ?? 'left', count: a.double ? 2 : 1 });
              feedback = `Clic sur « ${el.name} ».`;
              await sleep(900, ac.signal);
            }
          } else if (a.type === 'click') {
            if (mode === 'ui') feedback = 'Clic par coordonnées indisponible en mode interface : utilise click_element avec le numéro.';
            else {
            const pt = mapPoint(a.x, a.y, shot);
            await desktop.act({ kind: 'click', x: pt.x, y: pt.y, button: a.button ?? 'left', count: a.double ? 2 : 1 });
            feedback = 'Clic effectué.';
            await sleep(900, ac.signal);
            }
          } else if (a.type === 'type') {
            if (o.unattended && !o.allowTyping) feedback = 'Saisie refusée : cette routine n’autorise pas la saisie de texte.';
            else {
              const yes = await confirm({ title: 'L’IA veut taper du texte', message: 'Valider cette saisie ?', detail: `Fenêtre : ${shot.title || shot.proc}\n\n${a.text}`, danger: false });
              if (!yes) feedback = 'Saisie refusée par l’utilisateur.';
              else { await desktop.act({ kind: 'keys', keys: escapeSendKeys(a.text) }); feedback = 'Texte saisi.'; await sleep(500, ac.signal); }
            }
          } else if (a.type === 'key') {
            const k = toSendKeys(a.keys);
            if ('error' in k) feedback = `Touche refusée : ${k.error}`;
            else { await desktop.act({ kind: 'keys', keys: k.keys }); feedback = 'Touches envoyées.'; await sleep(700, ac.signal); }
          } else if (a.type === 'scroll') {
            await desktop.act({ kind: 'scroll', delta: a.dy });
            feedback = 'Défilement effectué.';
            await sleep(500, ac.signal);
          } else if (a.type === 'wait') {
            await sleep(a.ms, ac.signal);
            feedback = `Attendu ${a.ms} ms.`;
          } else if (a.type === 'open_url') {
            const c = checkUrl(a.url);
            if (!c.ok) feedback = `Lien refusé : ${c.reason}`;
            else { await deps.openExternal(c.url); feedback = 'Lien ouvert.'; await sleep(3000, ac.signal); }
          }
        } catch (e) {
          const m = e instanceof Error ? e.message : String(e);
          if (/BLOQUE/.test(m)) { result = { ok: false, summary: 'Arrêt de sécurité : fenêtre protégée au premier plan.', steps }; break; }
          feedback = `Erreur : ${m.slice(0, 200)}`;
        }
      }
      if (ac.signal.aborted) result = { ok: false, summary: 'Arrêté par l’utilisateur.', steps };
    } catch (e) {
      result = { ok: false, summary: ac.signal.aborted ? 'Arrêté par l’utilisateur.' : `Erreur : ${e instanceof Error ? e.message : String(e)}`, steps };
    } finally {
      if (stopKeyOk) deps.shortcut.unregister(STOP_KEY);
      current = null;
      deps.onActive?.(false);
      send({ kind: 'end', runId: id, ok: result.ok, text: result.summary, step: steps, max });
      logger.audit('agent', `Agent terminé (${result.ok ? 'réussi' : 'non abouti'}, ${steps} étape(s)) : ${result.summary}`);
    }
    return { ...result, steps };
  }

  reg.handle(
    'agent:start',
    z.object({ goal: z.string().trim().min(3).max(1000), mode: z.enum(['auto', 'vision', 'ui']).optional(), maxSteps: z.number().int().min(1).max(40).optional(), target: z.object({ providerId: z.string(), modelId: z.string() }).optional() }),
    async (i) => {
      if (current || starting) throw new Error('Un agent est déjà en cours.');
      // Lancement en arrière-plan : la progression arrive par les événements « agent:event ».
      void run(i).catch((e: unknown) => {
        send({ kind: 'end', runId: 'x', ok: false, text: e instanceof Error ? e.message : String(e) });
      });
      return true;
    },
  );
  reg.handle('agent:caps', null, async () => {
    const v = await deps.ai.visionStatus();
    const t = await deps.ai.textTarget();
    return {
      vision: v,
      ui: { available: !!t, model: t?.model ?? null, reason: t ? '' : 'Aucun modèle texte configuré.' },
      message: v.available ? null : 'Vision indisponible — les actions texte et les automatisations locales restent utilisables.',
    };
  });
  reg.handle('agent:script', z.object({ text: z.string().max(8000) }), async (i) => {
    if (current || starting) throw new Error('Un agent est déjà en cours.');
    const p = parseDeskScript(i.text);
    if (!p.ok) throw new Error(`Scénario invalide (ligne ${p.line}) : ${p.error}`);
    const ok = await confirm({ title: 'Exécuter ce scénario ?', message: `${p.steps.length} étape(s), sans IA.`, detail: `${i.text.trim().slice(0, 600)}\n\nLe scénario agira avec la souris et le clavier. Arrêt d’urgence : Ctrl+Alt+Q.`, danger: true });
    if (!ok) return false;
    void runScript(i.text).catch((e: unknown) => send({ kind: 'end', runId: 'x', ok: false, text: e instanceof Error ? e.message : String(e) }));
    return true;
  });
  reg.handle('agent:stop', null, () => {
    current?.ac.abort();
    return true;
  });
  reg.handle('agent:status', null, () => (current ? { running: true, goal: current.goal } : { running: false, goal: null }));
  reg.onDispose(() => current?.ac.abort());

  /** Exécute un scénario local (ouvrir, attendre, touches, cliquer « nom », vérifier « nom ») : aucune IA, mêmes garde-fous que l'agent. */
  async function runScript(text: string, o: { unattended?: boolean; countdownMs?: number } = {}): Promise<AgentResult> {
    if (current || starting) throw new Error('Un agent est déjà en cours : arrête-le d’abord (Ctrl+Alt+Q).');
    const parsed = parseDeskScript(text);
    if (!parsed.ok) throw new Error(`Scénario invalide (ligne ${parsed.line}) : ${parsed.error}`);
    starting = true;
    const id = randomUUID();
    const ac = new AbortController();
    current = { id, goal: 'Scénario local', ac };
    starting = false;
    const stopKeyOk = deps.shortcut.register(STOP_KEY, () => ac.abort());
    const steps = parsed.steps;
    logger.audit('agent', `Scénario local démarré (${steps.length} étape(s), sans IA${o.unattended ? ', routine' : ''})`);
    send({ kind: 'start', runId: id, goal: 'Scénario local (sans IA)', max: steps.length });
    deps.onActive?.(true, { goal: 'Scénario local (sans IA)' });
    let done = 0;
    let result: AgentResult = { ok: false, summary: 'Arrêté.', steps: 0 };
    const snap = async (): Promise<UiSnap> => {
      const u = await desktop.ui();
      const b = blockedForeground(u.proc, u.title);
      if (b) throw new Error(`BLOQUE : ${b}`);
      return u;
    };
    // Réessaie quelques secondes : l'arbre d'accessibilité d'une application (Discord…) se remplit après le premier accès.
    const waitFor = async (name: string, present: boolean, tries: number): Promise<{ ok: boolean; u: UiSnap; el: UiElement | null }> => {
      let u = await snap();
      for (let t = 0; ; t++) {
        const el = findUiElement(u.elements, name);
        if ((el !== null) === present || t >= tries || ac.signal.aborted) return { ok: (el !== null) === present, u, el };
        await sleep(1200, ac.signal);
        u = await snap();
      }
    };
    try {
      if (o.unattended) {
        deps.notify('AURADONTCAP exécute un scénario', `Départ dans ${Math.round((o.countdownMs ?? 10_000) / 1000)} s. Ctrl+Alt+Q pour annuler.`);
        send({ kind: 'step', runId: id, step: 0, max: steps.length, text: 'Départ imminent… (Ctrl+Alt+Q pour annuler)' });
        await sleep(o.countdownMs ?? 10_000, ac.signal);
      }
      for (const st of steps) {
        if (ac.signal.aborted) break;
        const label = st.type === 'url' ? `ouvrir ${st.url}` : st.type === 'wait' ? `attendre ${st.ms} ms` : st.type === 'keys' ? `touches ${st.keys}` : st.type === 'click' ? `cliquer « ${st.name} »` : `vérifier ${st.absent ? 'l’absence de ' : ''}« ${st.name} »`;
        send({ kind: 'step', runId: id, step: done + 1, max: steps.length, text: label });
        logger.audit('agent', `Scénario ${done + 1}/${steps.length} : ${label}`);
        if (st.type === 'url') { await deps.openExternal(st.url); await sleep(3000, ac.signal); }
        else if (st.type === 'wait') await sleep(st.ms, ac.signal);
        else if (st.type === 'keys') {
          const k = toSendKeys(st.keys);
          if ('error' in k) throw new Error(`Touche refusée : ${k.error}`);
          await snap();
          await desktop.act({ kind: 'keys', keys: k.keys });
          await sleep(700, ac.signal);
        } else if (st.type === 'click') {
          const r = await waitFor(st.name, true, 5);
          if (ac.signal.aborted) break;
          if (!r.el) throw new Error(`Élément « ${st.name} » introuvable dans « ${r.u.title || r.u.proc} ». Éléments lus : ${r.u.elements.slice(0, 12).map((e) => e.name).join(' ; ') || 'aucun'}.`);
          await desktop.act({ kind: 'click', x: r.el.x + Math.round(r.el.w / 2), y: r.el.y + Math.round(r.el.h / 2), button: 'left', count: 1 });
          await sleep(900, ac.signal);
        } else {
          const r = await waitFor(st.name, !st.absent, 3);
          if (ac.signal.aborted) break;
          if (!r.ok) throw new Error(st.absent ? `« ${st.name} » est toujours présent.` : `« ${st.name} » n’apparaît pas dans « ${r.u.title || r.u.proc} ».`);
        }
        done++;
      }
      result = ac.signal.aborted ? { ok: false, summary: 'Arrêté par l’utilisateur.', steps: done } : { ok: true, summary: `Scénario terminé (${done} étape(s)).`, steps: done };
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      result = { ok: false, summary: ac.signal.aborted ? 'Arrêté par l’utilisateur.' : `Étape ${done + 1} en échec : ${m.slice(0, 300)}`, steps: done };
    } finally {
      if (stopKeyOk) deps.shortcut.unregister(STOP_KEY);
      current = null;
      deps.onActive?.(false);
      send({ kind: 'end', runId: id, ok: result.ok, text: result.summary, step: done, max: steps.length });
      logger.audit('agent', `Scénario terminé (${result.ok ? 'réussi' : 'non abouti'}) : ${result.summary}`);
    }
    return result;
  }

  return { run, runScript, stop: () => current?.ac.abort(), running: () => current !== null };
}

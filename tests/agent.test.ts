import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/main/core/logger';
import { Registry } from '../src/main/core/registry';
import { registerAgentModule, parseStep } from '../src/main/modules/agent';
import { blockedForeground, escapeSendKeys, mapPoint, toSendKeys, type DeskAction, type Shot } from '../src/main/modules/agent/desktop';
import { registerAutomationModule } from '../src/main/modules/automation';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

describe('aides du contrôle de l’écran', () => {
  it('convertit les points de l’image vers l’écran réel, bornés', () => {
    const s = { width: 1280, height: 720, fullW: 2560, fullH: 1440 };
    expect(mapPoint(640, 360, s)).toEqual({ x: 1280, y: 720 });
    expect(mapPoint(-5, 9999, s)).toEqual({ x: 0, y: 1439 });
  });
  it('échappe le texte pour SendKeys sans rien perdre', () => {
    expect(escapeSendKeys('a+b^c%d~(e){f}[g]')).toBe('a{+}b{^}c{%}d{~}{(}e{)}{{}f{}}{[}g{]}');
    expect(escapeSendKeys('ligne1\nligne2\tx')).toBe('ligne1{ENTER}ligne2{TAB}x');
    expect(escapeSendKeys('é à ü 日本')).toBe('é à ü 日本');
  });
  it('traduit les combinaisons de touches et refuse les dangereuses', () => {
    expect(toSendKeys('ctrl+shift+m')).toEqual({ keys: '^+m' });
    expect(toSendKeys('Enter')).toEqual({ keys: '{ENTER}' });
    expect(toSendKeys('alt+left')).toEqual({ keys: '%{LEFT}' });
    expect(toSendKeys('f5')).toEqual({ keys: '{F5}' });
    for (const bad of ['alt+f4', 'ctrl+alt+delete', 'win+r', 'meta+e', 'ctrl+zzz', '']) expect('error' in toSendKeys(bad), bad).toBe(true);
  });
  it('ne pilote jamais terminaux, sécurité, registre, mots de passe, ni AURADONTCAP', () => {
    for (const [p, t] of [['powershell', ''], ['WindowsTerminal', 'x'], ['AURADONTCAP', ''], ['electron', ''], ['SecHealthUI', ''], ['chrome', 'Sécurité Windows'], ['x', 'Pare-feu Windows Defender'], ['chrome', 'Entrez votre mot de passe']]) expect(blockedForeground(p!, t!), `${p}/${t}`).not.toBeNull();
    expect(blockedForeground('Discord', 'Discord | #général')).toBeNull();
  });
  it('lit la réponse du modèle (JSON entouré de texte) et refuse le reste', () => {
    expect(parseStep('Voici : ```json\n{"thought":"je clique","action":{"type":"click","x":10,"y":20}}\n```')).toMatchObject({ ok: true, step: { action: { type: 'click', x: 10, y: 20 } } });
    expect(parseStep('{"action":{"type":"done"}}')).toMatchObject({ ok: true, step: { action: { type: 'done', summary: 'Terminé.' } } });
    for (const bad of ['pas de json', '{"action":{"type":"run","cmd":"calc"}}', '{"action":{"type":"click","x":"a","y":1}}', '{"action":{"type":"type","text":""}}', '{"action":']) expect(parseStep(bad).ok, bad).toBe(false);
  });
});

const shot = (over: Partial<Shot> = {}): Shot => ({ b64: 'QUJD', width: 1280, height: 720, fullW: 2560, fullH: 1440, proc: 'Discord', title: 'Discord | #salon', ...over });

function setup(opts: { replies: string[]; confirmOk?: boolean; shots?: Shot[] }) {
  const dir = mkdtempSync(join(tmpdir(), 'aura-agent-'));
  dirs.push(dir);
  const confirm = vi.fn(async () => opts.confirmOk ?? true);
  const reg = new Registry({ logger: new Logger(join(dir, 'l')), paths: { data: dir }, emit: () => undefined, confirm });
  const acts: DeskAction[] = [];
  let i = 0;
  const shots = opts.shots ?? [shot()];
  const desktop = { ui: vi.fn(async () => ({ proc: 'Discord', title: 'Discord', fullW: 2560, fullH: 1440, elements: [] })), shot: vi.fn(async () => shots[Math.min(i++, shots.length - 1)]!), act: vi.fn(async (a: DeskAction) => void acts.push(a)) };
  let r = 0;
  const complete = vi.fn(async () => ({ text: opts.replies[Math.min(r++, opts.replies.length - 1)]! }));
  const events: string[] = [];
  const active: boolean[] = [];
  const openExternal = vi.fn(async () => undefined);
  const noteVision = vi.fn();
  const registered: string[] = [];
  const tgt = async () => ({ provider: { id: 'p', label: 'Gemini', local: false } as never, apiKey: 'k', model: 'gemini-x' });
  const ai = { visionTarget: tgt, textTarget: tgt, visionStatus: async () => ({ available: true, model: 'gemini-x', provider: 'Gemini', source: 'test', reason: '' }), noteVision };
  const agent = registerAgentModule(reg, {
    ai: ai as never, openExternal, notify: () => undefined, desktop, complete: complete as never,
    shortcut: { register: (a) => (registered.push(a), true), unregister: () => undefined },
    onActive: (a) => active.push(a), sleep: async () => undefined,
  });
  return { agent, confirm, desktop, acts, complete, active, openExternal, noteVision, registered, events, reg };
}
const J = (a: object, thought = 't') => JSON.stringify({ thought, action: a });

describe('agent : boucle capture → décision → action', () => {
  it('demande l’accord, agit pour de vrai et s’arrête quand le modèle conclut', async () => {
    const t = setup({ replies: [J({ type: 'open_url', url: 'discord://-/channels/123456789012345678/987654321098765432' }), J({ type: 'click', x: 640, y: 360 }), J({ type: 'key', keys: 'ctrl+shift+m' }), J({ type: 'done', summary: 'Muet activé' })] });
    const r = await t.agent.run({ goal: 'Rejoindre le salon et me mettre muet' });
    expect(r).toMatchObject({ ok: true, summary: 'Muet activé', steps: 4 });
    expect(t.confirm).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(t.confirm.mock.calls[0])).toContain('Ctrl+Alt+Q');
    expect(t.openExternal).toHaveBeenCalledWith('discord://-/channels/123456789012345678/987654321098765432');
    expect(t.acts).toEqual([{ kind: 'click', x: 1280, y: 720, button: 'left', count: 1 }, { kind: 'keys', keys: '^+m' }]);
    expect(t.active).toEqual([true, false]);
    expect(t.registered).toEqual(['Control+Alt+Q']);
    expect(t.noteVision).toHaveBeenCalled();
  });
  it('sans accord de l’utilisateur : aucune capture, aucune action', async () => {
    const t = setup({ replies: [J({ type: 'done' })], confirmOk: false });
    const r = await t.agent.run({ goal: 'Faire quelque chose' });
    expect(r.ok).toBe(false);
    expect(t.desktop.shot).not.toHaveBeenCalled();
    expect(t.active).toEqual([]);
  });
  it('s’arrête net si une fenêtre protégée passe au premier plan', async () => {
    const t = setup({ replies: [J({ type: 'click', x: 1, y: 1 })], shots: [shot(), shot({ proc: 'powershell', title: 'Windows PowerShell' })] });
    const r = await t.agent.run({ goal: 'Test', unattended: true, countdownMs: 0 });
    expect(r.ok).toBe(false);
    expect(r.summary).toMatch(/sécurité/i);
    expect(t.acts).toHaveLength(1);
  });
  it('la saisie de texte est validée par l’utilisateur, et interdite en routine', async () => {
    const a = setup({ replies: [J({ type: 'type', text: 'bonjour' }), J({ type: 'done' })] });
    await a.agent.run({ goal: 'Écrire un mot' });
    expect(a.confirm).toHaveBeenCalledTimes(2);
    expect(a.acts).toEqual([{ kind: 'keys', keys: 'bonjour' }]);
    const b = setup({ replies: [J({ type: 'type', text: 'x' }), J({ type: 'done' })] });
    await b.agent.run({ goal: 'Routine', unattended: true });
    expect(b.confirm).not.toHaveBeenCalled();
    expect(b.acts).toEqual([]);
  });
  it('coupe les boucles, les réponses invalides et les limites d’étapes', async () => {
    const loop = setup({ replies: [J({ type: 'click', x: 5, y: 5 })] });
    expect((await loop.agent.run({ goal: 'Boucle', maxSteps: 10 })).summary).toMatch(/répétée/);
    const bad = setup({ replies: ['n’importe quoi'] });
    expect((await bad.agent.run({ goal: 'Format' })).summary).toMatch(/format/);
    const long = setup({ replies: [J({ type: 'click', x: 1, y: 1 }), J({ type: 'click', x: 2, y: 2 }), J({ type: 'click', x: 3, y: 3 })] });
    expect((await long.agent.run({ goal: 'Long', maxSteps: 2 })).summary).toMatch(/Limite de 2/);
  });
  it('refuse un lien ou des touches interdits sans les exécuter', async () => {
    const t = setup({ replies: [J({ type: 'open_url', url: 'file:///C:/x.exe' }), J({ type: 'key', keys: 'alt+f4' }), J({ type: 'done' })] });
    await t.agent.run({ goal: 'Test' });
    expect(t.openExternal).not.toHaveBeenCalled();
    expect(t.acts).toEqual([]);
  });
  it('un seul agent à la fois, et arrêt par stop()', async () => {
    const t = setup({ replies: [J({ type: 'wait', ms: 1000 })] });
    t.complete.mockImplementation(async () => {
      t.agent.stop();
      return { text: J({ type: 'wait', ms: 1000 }) };
    });
    const p = t.agent.run({ goal: 'Attendre' });
    await expect(t.agent.run({ goal: 'Autre' })).rejects.toThrow(/déjà en cours/);
    expect((await p).summary).toMatch(/Arrêté/);
  });
});

describe('routine avec agent', () => {
  it('l’accord est demandé une fois à l’enregistrement ; refusé = rien n’est créé', async () => {
    const mk = (ok: boolean) => {
      const dir = mkdtempSync(join(tmpdir(), 'aura-auto-'));
      dirs.push(dir);
      const confirm = vi.fn(async () => ok);
      const reg = new Registry({ logger: new Logger(join(dir, 'l')), paths: { data: dir }, emit: () => undefined, confirm });
      registerAutomationModule(reg, { notify: () => undefined, addTask: () => undefined, launchGame: async () => undefined, addSampleListener: () => () => undefined, subscribe: () => undefined, unsubscribe: () => undefined, findProcesses: async () => [], killPid: () => undefined, openUrl: async () => undefined, runAgent: async () => ({ ok: true, summary: 'ok' }), runScript: async () => ({ ok: true, summary: 'ok' }), tickMs: 1e9, startupDelayMs: 1e9 });
      return { reg, confirm };
    };
    const rule = { name: 'Discord 8h', enabled: true, trigger: { type: 'daily', time: '08:00', days: [1, 2, 3, 4, 5] }, actions: [{ type: 'agent', goal: 'Rejoins le salon vocal et mets-toi muet' }], cooldownSec: 60 };
    const yes = mk(true);
    expect(((await yes.reg.invoke('auto:save', rule)) as { ok: boolean }).ok).toBe(true);
    expect(JSON.stringify(yes.confirm.mock.calls[0])).toContain('Ctrl+Alt+Q');
    const no = mk(false);
    expect(((await no.reg.invoke('auto:save', rule)) as { ok: boolean }).ok).toBe(false);
    expect((((await no.reg.invoke('auto:list')) as { data: { rules: unknown[] } }).data).rules).toHaveLength(0);
  });
});

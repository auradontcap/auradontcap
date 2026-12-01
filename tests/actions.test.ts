import { describe, expect, it } from 'vitest';
import { MAX_PROPOSALS, parseProposals, runAction, validate } from '../src/renderer/actions';

const block = (o: unknown) => '```aura-action\n' + (typeof o === 'string' ? o : JSON.stringify(o)) + '\n```';

describe('actions proposées par l’IA', () => {
  it('extrait les blocs et nettoie le texte affiché', () => {
    const r = parseProposals(`Je te propose ça.\n${block({ type: 'create_task', title: 'Payer', due: '2026-12-01' })}\nFin.`);
    expect(r.text).toBe('Je te propose ça.\n\nFin.');
    expect(r.proposals).toHaveLength(1);
    expect(r.proposals[0]!.action).toMatchObject({ type: 'create_task', title: 'Payer', priority: 'normal', due: '2026-12-01' });
  });
  it('refuse toute action hors liste (exécution de code, suppression, shell…)', () => {
    for (const type of ['run_command', 'delete_file', 'kill_process', 'service_stop', 'disable_defender', 'powershell', '__proto__']) {
      const r = parseProposals(block({ type, command: 'rm -rf /' }));
      expect(r.proposals[0]!.action).toBeUndefined();
      expect(r.proposals[0]!.error).toMatch(/non autorisée/);
    }
  });
  it('signale un JSON illisible sans planter', () => {
    expect(parseProposals(block('{pas du json')).proposals[0]!.error).toMatch(/JSON/);
    expect(validate(null).error).toBeTruthy();
    expect(validate([]).error).toBeTruthy();
  });
  it('valide les champs : titres, dates, pages, rappels', () => {
    expect(validate({ type: 'create_task', title: '  ' }).error).toBeTruthy();
    expect(validate({ type: 'create_task', title: 'x', due: '2026-13-45' }).action).toMatchObject({ due: null });
    expect(validate({ type: 'create_event', title: 'x', start: 'demain' }).error).toBeTruthy();
    expect(validate({ type: 'open_page', page: '../etc' }).error).toBeTruthy();
    expect(validate({ type: 'open_page', page: 'tasks' }).action).toEqual({ type: 'open_page', page: 'tasks' });
    expect(validate({ type: 'create_event', title: 'x', start: '2026-12-01T10:00', remindMin: -5 }).action).toMatchObject({ remindMin: null });
  });
  it('limite le nombre de propositions', () => {
    const t = Array.from({ length: 12 }, () => block({ type: 'defender_quick_scan' })).join('\n');
    expect(parseProposals(t).proposals).toHaveLength(MAX_PROPOSALS);
  });
  it('n’exécute rien tant qu’on n’appelle pas runAction, et passe par les canaux existants', async () => {
    const calls: [string, unknown][] = [];
    const nav: string[] = [];
    const deps = { call: async (c: string, p?: unknown) => { calls.push([c, p]); return undefined as never; }, navigate: (p: string) => void nav.push(p) };
    const { proposals } = parseProposals(block({ type: 'create_note', title: 'N', body: 'b' }) + block({ type: 'defender_quick_scan' }) + block({ type: 'open_page', page: 'notes' }));
    expect(calls).toHaveLength(0);
    for (const p of proposals) await runAction(p.action!, deps);
    expect(calls.map((c) => c[0])).toEqual(['org:notes:save', 'sec:scan:start']);
    expect(calls[1]![1]).toEqual({ type: 'quick' });
    expect(nav).toEqual(['notes']);
  });
});

import { cleanForSpeech } from '../src/renderer/speech';
describe('lecture à voix haute', () => {
  it('ne lit ni les blocs d’actions, ni le code, ni les symboles Markdown, ni les URL', () => {
    const t = 'Voici **un résumé** :\n- point un\n- point deux\n```aura-action\n{"type":"create_task"}\n```\nVoir [la doc](https://x.fr/a) ou https://exemple.com/long `code`.';
    expect(cleanForSpeech(t)).toBe('Voici un résumé : point un point deux Voir la doc ou lien code.');
    expect(cleanForSpeech('Début ```aura-action {"type":"x"')).toBe('Début');
  });
});

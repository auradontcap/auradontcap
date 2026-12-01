import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgendaEvent, Note, Task } from '../src/shared/types';
import { Logger } from '../src/main/core/logger';
import { Registry } from '../src/main/core/registry';
import { registerOrganisationModule } from '../src/main/modules/organisation';
import { dueReminders } from '../src/main/modules/organisation/reminders';

let dir: string;
const mk = (notify = vi.fn()) => {
  const reg = new Registry({ logger: new Logger(join(dir, 'logs')), paths: { data: dir }, emit: () => undefined, confirm: async () => true });
  const api = registerOrganisationModule(reg, { notify });
  return { reg, api, notify };
};
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'aura-org-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const ev = (o: Partial<AgendaEvent>): AgendaEvent => ({ id: 'e', title: 't', start: 1_000_000, end: null, place: '', detail: '', remindMin: 10, notified: false, ...o });

describe('rappels', () => {
  it('se déclenchent dans la fenêtre prévue seulement', () => {
    expect(dueReminders([ev({})], 1_000_000 - 11 * 60_000)).toHaveLength(0);
    expect(dueReminders([ev({})], 1_000_000 - 9 * 60_000)).toHaveLength(1);
    expect(dueReminders([ev({})], 1_000_000 + 2 * 3_600_000)).toHaveLength(0);
  });
  it('ignorent les événements sans rappel ou déjà notifiés', () => {
    expect(dueReminders([ev({ remindMin: null }), ev({ notified: true })], 1_000_000)).toHaveLength(0);
  });
});

describe('notes, tâches, agenda', () => {
  it('crée, modifie, trie (épinglées d’abord) et supprime des notes', async () => {
    const { reg } = mk();
    const a = (await reg.invoke('org:notes:save', { title: 'A', body: 'x', tags: [], pinned: false })) as { ok: true; data: Note };
    await reg.invoke('org:notes:save', { title: 'B', body: 'y', tags: ['t'], pinned: true });
    const list = ((await reg.invoke('org:notes:list')) as { data: Note[] }).data;
    expect(list.map((n) => n.title)).toEqual(['B', 'A']);
    await reg.invoke('org:notes:save', { id: a.data.id, title: 'A2', body: 'x', tags: [], pinned: false });
    await reg.invoke('org:notes:delete', { id: a.data.id });
    expect(((await reg.invoke('org:notes:list')) as { data: Note[] }).data).toHaveLength(1);
  });
  it('rejette une note sans titre', async () => {
    const r = (await mk().reg.invoke('org:notes:save', { title: ' ', body: '', tags: [], pinned: false })) as { ok: boolean };
    expect(r.ok).toBe(false);
  });
  it('renseigne doneAt quand une tâche est terminée, le retire sinon', async () => {
    const { reg } = mk();
    const base = { title: 'T', detail: '', priority: 'normal', due: null, project: '' };
    const t = ((await reg.invoke('org:tasks:save', { ...base, status: 'todo' })) as { data: Task }).data;
    expect(t.doneAt).toBeNull();
    const d = ((await reg.invoke('org:tasks:save', { ...base, id: t.id, status: 'done' })) as { data: Task }).data;
    expect(d.doneAt).not.toBeNull();
    const r = ((await reg.invoke('org:tasks:save', { ...base, id: t.id, status: 'doing' })) as { data: Task }).data;
    expect(r.doneAt).toBeNull();
  });
  it('refuse une échéance mal formée et une fin avant le début', async () => {
    const { reg } = mk();
    expect(((await reg.invoke('org:tasks:save', { title: 'T', detail: '', status: 'todo', priority: 'low', due: '12/03/2026', project: '' })) as { ok: boolean }).ok).toBe(false);
    expect(((await reg.invoke('org:events:save', { title: 'E', start: 2000, end: 1000, place: '', detail: '', remindMin: null })) as { ok: boolean }).ok).toBe(false);
  });
  it('notifie une seule fois, puis de nouveau après modification', async () => {
    const { reg, api, notify } = mk();
    const start = Date.now() + 5 * 60_000;
    const e = ((await reg.invoke('org:events:save', { title: 'RDV', start, end: null, place: 'Bureau', detail: '', remindMin: 10 })) as { data: AgendaEvent }).data;
    expect(api.collectReminders()).toHaveLength(1);
    expect(api.collectReminders()).toHaveLength(0);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]?.[0]).toBe('RDV');
    await reg.invoke('org:events:save', { id: e.id, title: 'RDV', start, end: null, place: 'Bureau', detail: '', remindMin: 10 });
    expect(api.collectReminders()).toHaveLength(1);
  });
  it('persiste sur disque entre deux démarrages', async () => {
    await mk().reg.invoke('org:notes:save', { title: 'Persistante', body: '', tags: [], pinned: false });
    const again = ((await mk().reg.invoke('org:notes:list')) as { data: Note[] }).data;
    expect(again[0]?.title).toBe('Persistante');
  });
});

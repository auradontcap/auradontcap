import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import type { AgendaEvent, Note, Task } from '../../../shared/types';
import type { Registry } from '../../core/registry';
import { JsonStore } from '../../core/store';
import { dueReminders } from './reminders';

const MAX = 5000;

interface State {
  notes: Note[];
  tasks: Task[];
  events: AgendaEvent[];
}

const noteIn = z.object({
  id: z.string().optional(),
  title: z.string().trim().min(1).max(200),
  body: z.string().max(100_000),
  tags: z.array(z.string().trim().min(1).max(40)).max(20),
  pinned: z.boolean(),
});
const taskIn = z.object({
  id: z.string().optional(),
  title: z.string().trim().min(1).max(300),
  detail: z.string().max(5000),
  status: z.enum(['todo', 'doing', 'done']),
  priority: z.enum(['low', 'normal', 'high']),
  due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  project: z.string().trim().max(80),
});
const eventIn = z.object({
  id: z.string().optional(),
  title: z.string().trim().min(1).max(200),
  start: z.number().int().positive(),
  end: z.number().int().positive().nullable(),
  place: z.string().max(200),
  detail: z.string().max(5000),
  remindMin: z.number().int().min(0).max(10_080).nullable(),
});

export interface OrganisationApi {
  
  collectReminders: (now?: number) => AgendaEvent[];
  
  addTask: (title: string, priority: Task['priority'], detail?: string) => Task;
}


export function registerOrganisationModule(reg: Registry, deps: { notify?: (title: string, body: string) => void } = {}): OrganisationApi {
  const store = new JsonStore<State>(join(reg.services.paths.data, 'organisation.json'), { notes: [], tasks: [], events: [] });

  reg.handle('org:notes:list', null, () => [...store.get().notes].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt));
  reg.handle('org:notes:save', noteIn, (i) => {
    const now = Date.now();
    let out!: Note;
    store.update((d) => {
      const ex = i.id ? d.notes.find((n) => n.id === i.id) : undefined;
      if (ex) {
        Object.assign(ex, { title: i.title, body: i.body, tags: i.tags, pinned: i.pinned, updatedAt: now });
        out = ex;
      } else {
        if (d.notes.length >= MAX) throw new Error(`Limite de ${MAX} notes atteinte.`);
        out = { id: randomUUID(), title: i.title, body: i.body, tags: i.tags, pinned: i.pinned, createdAt: now, updatedAt: now };
        d.notes.push(out);
      }
    });
    return out;
  });
  reg.handle('org:notes:delete', z.object({ id: z.string() }), ({ id }) => {
    store.update((d) => void (d.notes = d.notes.filter((n) => n.id !== id)));
    return true;
  });

  reg.handle('org:tasks:list', null, () => store.get().tasks);
  reg.handle('org:tasks:save', taskIn, (i) => {
    const now = Date.now();
    let out!: Task;
    store.update((d) => {
      const ex = i.id ? d.tasks.find((t) => t.id === i.id) : undefined;
      if (ex) {
        const wasDone = ex.status === 'done';
        Object.assign(ex, { title: i.title, detail: i.detail, status: i.status, priority: i.priority, due: i.due, project: i.project, updatedAt: now });
        if (i.status === 'done' && !wasDone) ex.doneAt = now;
        if (i.status !== 'done') ex.doneAt = null;
        out = ex;
      } else {
        if (d.tasks.length >= MAX) throw new Error(`Limite de ${MAX} tâches atteinte.`);
        out = { id: randomUUID(), title: i.title, detail: i.detail, status: i.status, priority: i.priority, due: i.due, project: i.project, createdAt: now, updatedAt: now, doneAt: i.status === 'done' ? now : null };
        d.tasks.push(out);
      }
    });
    return out;
  });
  reg.handle('org:tasks:delete', z.object({ id: z.string() }), ({ id }) => {
    store.update((d) => void (d.tasks = d.tasks.filter((t) => t.id !== id)));
    return true;
  });

  reg.handle('org:events:list', null, () => [...store.get().events].sort((a, b) => a.start - b.start));
  reg.handle('org:events:save', eventIn, (i) => {
    if (i.end !== null && i.end < i.start) throw new Error('La fin doit être après le début.');
    let out!: AgendaEvent;
    store.update((d) => {
      const ex = i.id ? d.events.find((e) => e.id === i.id) : undefined;
      if (ex) {
        // Un événement modifié (date ou rappel) peut de nouveau être notifié.
        Object.assign(ex, { title: i.title, start: i.start, end: i.end, place: i.place, detail: i.detail, remindMin: i.remindMin, notified: false });
        out = ex;
      } else {
        if (d.events.length >= MAX) throw new Error(`Limite de ${MAX} événements atteinte.`);
        out = { id: randomUUID(), title: i.title, start: i.start, end: i.end, place: i.place, detail: i.detail, remindMin: i.remindMin, notified: false };
        d.events.push(out);
      }
    });
    return out;
  });
  reg.handle('org:events:delete', z.object({ id: z.string() }), ({ id }) => {
    store.update((d) => void (d.events = d.events.filter((e) => e.id !== id)));
    return true;
  });

  const collectReminders = (now = Date.now()): AgendaEvent[] => {
    const due = dueReminders(store.get().events, now);
    if (due.length === 0) return [];
    store.update((d) => {
      for (const e of d.events) if (due.some((x) => x.id === e.id)) e.notified = true;
    });
    for (const e of due) {
      const t = new Date(e.start).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
      deps.notify?.(e.title, `${t}${e.place ? ' · ' + e.place : ''}`);
    }
    return due;
  };

  const timer = setInterval(() => collectReminders(), 30_000);
  timer.unref?.();
  reg.onDispose(() => clearInterval(timer));
  const addTask = (title: string, priority: Task['priority'], detail = ''): Task => {
    const now = Date.now();
    const t: Task = { id: randomUUID(), title: title.slice(0, 300), detail: detail.slice(0, 5000), status: 'todo', priority, due: null, project: '', createdAt: now, updatedAt: now, doneAt: null };
    store.update((d) => {
      if (d.tasks.length >= MAX) throw new Error(`Limite de ${MAX} tâches atteinte.`);
      d.tasks.push(t);
    });
    return t;
  };

  return { collectReminders, addTask };
}

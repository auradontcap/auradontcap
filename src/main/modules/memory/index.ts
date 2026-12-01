import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import type { Conversation, ConversationSummary, MemoryItem } from '../../../shared/types';
import { JsonStore } from '../../core/store';
import type { Registry } from '../../core/registry';
import { buildMemoryContext } from './context';

const MAX_CONVERSATIONS = 1000;
const MAX_MEMORY_ITEMS = 300;

interface State {
  conversations: Conversation[];
  items: MemoryItem[];
}

export interface MemoryApi {
  getMemoryContext: () => { text: string; count: number; truncated: boolean };
}

const message = z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(200_000), meta: z.string().max(400).optional() });
const title = (t: string) => t.trim().replace(/\s+/g, ' ').slice(0, 80) || 'Nouvelle conversation';


export function registerMemoryModule(reg: Registry): MemoryApi {
  const { logger, confirm, paths } = reg.services;
  const store = new JsonStore<State>(join(paths.data, 'memory.json'), { conversations: [], items: [] });

  const summary = (c: Conversation): ConversationSummary => ({
    id: c.id,
    title: c.title,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    count: c.messages.length,
    preview: (c.messages.find((m) => m.role === 'assistant' && m.content)?.content ?? c.messages[0]?.content ?? '').slice(0, 140),
  });

  reg.handle('conv:list', null, () => [...store.get().conversations].sort((a, b) => b.updatedAt - a.updatedAt).map(summary));

  reg.handle('conv:get', z.object({ id: z.string() }), ({ id }) => {
    const c = store.get().conversations.find((x) => x.id === id);
    if (!c) throw new Error('Conversation introuvable.');
    return c;
  });

  reg.handle('conv:save', z.object({ id: z.string().min(1).max(80), title: z.string().max(200), messages: z.array(message).max(500) }), (input) => {
    const now = Date.now();
    store.update((d) => {
      const existing = d.conversations.find((c) => c.id === input.id);
      if (existing) {
        existing.messages = input.messages;
        existing.updatedAt = now;
        if (!existing.title || existing.title === 'Nouvelle conversation') existing.title = title(input.title);
      } else {
        if (d.conversations.length >= MAX_CONVERSATIONS) throw new Error(`Limite de ${MAX_CONVERSATIONS} conversations atteinte : supprimez-en avant d'en créer.`);
        d.conversations.push({ id: input.id, title: title(input.title), createdAt: now, updatedAt: now, messages: input.messages });
      }
    });
    return true;
  });

  reg.handle('conv:rename', z.object({ id: z.string(), title: z.string().min(1).max(200) }), (input) => {
    store.update((d) => {
      const c = d.conversations.find((x) => x.id === input.id);
      if (!c) throw new Error('Conversation introuvable.');
      c.title = title(input.title);
    });
    return true;
  });

  reg.handle('conv:delete', z.object({ id: z.string() }), ({ id }) => {
    store.update((d) => {
      d.conversations = d.conversations.filter((c) => c.id !== id);
    });
    logger.audit('memory', 'Conversation supprimée');
    return true;
  });

  reg.handle('conv:clear', null, async () => {
    const n = store.get().conversations.length;
    if (n === 0) return 0;
    const ok = await confirm({ title: 'Supprimer toutes les conversations', message: `Supprimer définitivement ${n} conversation(s) ?`, detail: 'Cette action est irréversible. La mémoire personnelle n’est pas touchée.', danger: true });
    if (!ok) return -1;
    store.update((d) => {
      d.conversations = [];
    });
    logger.audit('memory', `${n} conversation(s) supprimée(s)`);
    return n;
  });

  reg.handle('mem:list', null, () => [...store.get().items].sort((a, b) => a.createdAt - b.createdAt));

  reg.handle(
    'mem:save',
    z.object({
      id: z.string().optional(),
      kind: z.enum(['instruction', 'preference', 'info', 'project']),
      text: z.string().trim().min(1).max(1000),
      enabled: z.boolean(),
    }),
    (input) => {
      const now = Date.now();
      let saved: MemoryItem | undefined;
      store.update((d) => {
        const existing = input.id ? d.items.find((i) => i.id === input.id) : undefined;
        if (existing) {
          Object.assign(existing, { kind: input.kind, text: input.text, enabled: input.enabled, updatedAt: now });
          saved = existing;
        } else {
          if (d.items.length >= MAX_MEMORY_ITEMS) throw new Error(`Limite de ${MAX_MEMORY_ITEMS} éléments atteinte : supprimez-en avant d'en ajouter.`);
          saved = { id: randomUUID(), kind: input.kind, text: input.text, enabled: input.enabled, createdAt: now, updatedAt: now };
          d.items.push(saved);
        }
      });
      logger.audit('memory', `Élément de mémoire ${input.id ? 'modifié' : 'ajouté'} (${input.kind})`);
      return saved;
    },
  );

  reg.handle('mem:delete', z.object({ id: z.string() }), ({ id }) => {
    store.update((d) => {
      d.items = d.items.filter((i) => i.id !== id);
    });
    logger.audit('memory', 'Élément de mémoire supprimé');
    return true;
  });

  return { getMemoryContext: () => buildMemoryContext(store.get().items) };
}

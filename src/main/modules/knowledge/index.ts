import { existsSync, realpathSync } from 'node:fs';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import type { Registry } from '../../core/registry';
import { JsonStore } from '../../core/store';
import { isProtectedPath, isSafePath } from '../projects/files';
import { buildGraph, parseNote, resolveLink, safeNotePath } from './parse';

export interface KnowledgeDeps {
  home: string;
  trash: (p: string) => Promise<void>;
}
export interface NoteMeta { path: string; title: string; links: string[]; tags: string[]; mtime: number; size: number }

const MAX_NOTES = 5000;
const MAX_BYTES = 2 * 1024 * 1024;
const SKIP = new Set(['node_modules', '.git', '.obsidian', '.trash']);

async function walk(root: string, rel = '', out: string[] = []): Promise<string[]> {
  for (const e of await readdir(join(root, rel), { withFileTypes: true })) {
    if (e.name.startsWith('.') || SKIP.has(e.name) || e.isSymbolicLink()) continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) await walk(root, r, out);
    else if (/\.md$/i.test(e.name)) out.push(r);
    if (out.length >= MAX_NOTES) break;
  }
  return out;
}

/** Coffre de notes Markdown (compatible Obsidian : fichiers .md, liens [[ ]], #tags). Tout reste dans le dossier choisi. */
export function registerKnowledgeModule(reg: Registry, deps: KnowledgeDeps): void {
  const { logger, confirm, paths } = reg.services;
  const store = new JsonStore<{ dir: string }>(join(paths.data, 'knowledge.json'), { dir: '' });
  const cache = new Map<string, NoteMeta>();

  const root = (): string => {
    const d = store.get().dir;
    if (!d || !existsSync(d)) throw new Error('Aucun coffre : choisis un dossier pour tes notes.');
    return d;
  };
  const index = async (): Promise<{ notes: NoteMeta[]; truncated: boolean }> => {
    const r = root();
    const files = await walk(r);
    const notes: NoteMeta[] = [];
    for (const f of files) {
      const full = safeNotePath(r, f);
      const s = await stat(full);
      const c = cache.get(full);
      if (c && c.mtime === s.mtimeMs && c.size === s.size) {
        notes.push({ ...c, path: f });
        continue;
      }
      const txt = s.size <= MAX_BYTES ? await readFile(full, 'utf8') : '';
      const p = parseNote(txt, f.split('/').pop()!);
      const m = { path: f, title: p.title, links: p.links, tags: p.tags, mtime: s.mtimeMs, size: s.size };
      cache.set(full, m);
      notes.push(m);
    }
    return { notes: notes.sort((a, b) => b.mtime - a.mtime), truncated: files.length >= MAX_NOTES };
  };
  const rel = z.object({ path: z.string().min(1).max(500) });

  reg.handle('kb:get', null, () => ({ dir: store.get().dir, exists: !!store.get().dir && existsSync(store.get().dir) }));
  reg.handle('kb:set', z.object({ dir: z.string().max(1024) }), async ({ dir }) => {
    if (dir !== '') {
      if (!isSafePath(dir) || isProtectedPath(dir, deps.home) || !(await stat(dir).then((s) => s.isDirectory(), () => false))) throw new Error('Dossier refusé : choisis un dossier ordinaire (pas un dossier système).');
      dir = realpathSync(dir);
    }
    store.update((d) => void (d.dir = dir));
    cache.clear();
    logger.audit('knowledge', dir ? `Coffre de notes : ${dir}` : 'Coffre de notes : retiré (les fichiers restent intacts)');
    return { dir, exists: !!dir };
  });
  reg.handle('kb:list', null, async () => index());
  reg.handle('kb:graph', null, async () => {
    const { notes, truncated } = await index();
    return { ...buildGraph(notes), truncated };
  });
  reg.handle('kb:links', rel, async ({ path }) => {
    const { notes } = await index();
    const all = notes.map((n) => n.path);
    const me = notes.find((n) => n.path === path);
    return {
      backlinks: notes.filter((n) => n.path !== path && n.links.some((l) => resolveLink(l, all) === path)).map((n) => ({ path: n.path, title: n.title })),
      outgoing: (me?.links ?? []).map((l) => ({ target: l, path: resolveLink(l, all) })),
      tags: me?.tags ?? [],
    };
  });
  reg.handle('kb:read', rel, async ({ path }) => {
    const full = safeNotePath(root(), path);
    const s = await stat(full);
    if (s.size > MAX_BYTES) throw new Error('Note trop volumineuse (plus de 2 Mo).');
    return readFile(full, 'utf8');
  });
  reg.handle('kb:write', z.object({ path: z.string().min(1).max(500), content: z.string().max(MAX_BYTES) }), async ({ path, content }) => {
    const full = safeNotePath(root(), path);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, content, 'utf8');
    return true;
  });
  reg.handle('kb:create', rel, async ({ path }) => {
    const full = safeNotePath(root(), path);
    if (existsSync(full)) throw new Error('Une note porte déjà ce nom.');
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, `# ${path.split('/').pop()!.replace(/\.md$/i, '')}\n\n`, 'utf8');
    return path;
  });
  reg.handle('kb:delete', rel, async ({ path }) => {
    const full = safeNotePath(root(), path);
    const ok = await confirm({ title: 'Supprimer la note', message: `Mettre « ${path} » à la corbeille ?`, detail: 'La note va dans la corbeille Windows : tu peux la restaurer.', danger: true });
    if (!ok) return false;
    await deps.trash(full);
    cache.delete(full);
    logger.audit('knowledge', `Note mise à la corbeille : ${path}`);
    return true;
  });
  reg.handle('kb:search', z.object({ q: z.string().min(1).max(200) }), async ({ q }) => {
    const r = root();
    const n = q.toLowerCase();
    const hits: { path: string; title: string; line: string }[] = [];
    for (const m of (await index()).notes) {
      if (hits.length >= 60) break;
      const txt = m.size <= MAX_BYTES ? await readFile(safeNotePath(r, m.path), 'utf8') : '';
      const i = txt.toLowerCase().indexOf(n);
      if (i >= 0 || m.title.toLowerCase().includes(n)) hits.push({ path: m.path, title: m.title, line: i >= 0 ? txt.slice(Math.max(0, i - 40), i + 80).replace(/\s+/g, ' ') : '' });
    }
    return hits;
  });
}

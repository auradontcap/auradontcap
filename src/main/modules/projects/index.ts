import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { Project } from '../../../shared/types';
import type { Registry } from '../../core/registry';
import { JsonStore } from '../../core/store';
import { isProtectedPath, isRiskyFile, isSafePath, label, largestFiles, listDir, searchFiles } from './files';

export interface FilesDeps {
  
  places: () => { name: string; path: string }[];
  home: string;
  openPath: (p: string) => Promise<string>;
  reveal: (p: string) => void;
  trash: (p: string) => Promise<void>;
}

const pathIn = z.object({ path: z.string().min(1).max(1024) });
const isDir = (p: string) => stat(p).then((s) => s.isDirectory(), () => false);

export function registerProjectsModule(reg: Registry, deps: FilesDeps): void {
  const { logger, confirm, paths } = reg.services;
  const store = new JsonStore<{ projects: Project[] }>(join(paths.data, 'projects.json'), { projects: [] });

  reg.handle('proj:list', null, () => [...store.get().projects].sort((a, b) => b.updatedAt - a.updatedAt));
  reg.handle(
    'proj:save',
    z.object({
      id: z.string().optional(),
      name: z.string().trim().min(1).max(100),
      description: z.string().max(2000),
      path: z.string().max(1024).nullable(),
      status: z.enum(['active', 'paused', 'done']),
    }),
    async (i) => {
      if (i.path !== null && (!isSafePath(i.path) || !(await isDir(i.path)))) throw new Error('Le dossier du projet n’existe pas.');
      const now = Date.now();
      let out!: Project;
      store.update((d) => {
        const ex = i.id ? d.projects.find((p) => p.id === i.id) : undefined;
        if (ex) {
          Object.assign(ex, { name: i.name, description: i.description, path: i.path, status: i.status, updatedAt: now });
          out = ex;
        } else {
          if (d.projects.length >= 500) throw new Error('Limite de 500 projets atteinte.');
          out = { id: randomUUID(), name: i.name, description: i.description, path: i.path, status: i.status, createdAt: now, updatedAt: now };
          d.projects.push(out);
        }
      });
      return out;
    },
  );
  
  reg.handle('proj:delete', z.object({ id: z.string() }), ({ id }) => {
    store.update((d) => void (d.projects = d.projects.filter((p) => p.id !== id)));
    return true;
  });

  reg.handle('file:places', null, () => deps.places());
  reg.handle('file:list', pathIn, ({ path }) => listDir(path));
  reg.handle('file:search', z.object({ path: z.string().min(1).max(1024), query: z.string().max(200) }), ({ path, query }) => searchFiles(path, query));
  reg.handle('file:largest', pathIn, ({ path }) => largestFiles(path));

  reg.handle('file:reveal', pathIn, ({ path }) => {
    if (!isSafePath(path)) throw new Error('Chemin invalide.');
    deps.reveal(path);
    return true;
  });

  reg.handle('file:open', pathIn, async ({ path }) => {
    if (!isSafePath(path)) throw new Error('Chemin invalide.');
    if (isRiskyFile(path)) {
      const ok = await confirm({
        title: 'Ouvrir un fichier exécutable',
        message: `Ouvrir « ${label(path)} » ?`,
        detail: `Ce type de fichier peut lancer un programme.\n${path}\n\nN’ouvre que des fichiers dont tu connais l’origine.`,
        danger: true,
      });
      if (!ok) return false;
    }
    const err = await deps.openPath(path);
    if (err) throw new Error(err);
    logger.audit('files', `Ouverture : ${path}`);
    return true;
  });

  // Mise à la corbeille Windows (récupérable), jamais suppression définitive, avec confirmation.
  reg.handle('file:trash', pathIn, async ({ path }) => {
    if (!isSafePath(path)) throw new Error('Chemin invalide.');
    if (isProtectedPath(path, deps.home)) throw new Error('Ce dossier est protégé : AURADONTCAP ne supprime rien à cet emplacement.');
    const ok = await confirm({
      title: 'Mettre à la corbeille',
      message: `Mettre « ${label(path)} » à la corbeille ?`,
      detail: `${path}\n\nTu pourras le restaurer depuis la corbeille Windows.`,
      danger: true,
    });
    if (!ok) return false;
    await deps.trash(path);
    logger.audit('files', `Mis à la corbeille : ${path}`);
    return true;
  });
}

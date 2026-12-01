import { promises as fs } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import type { Registry } from '../../core/registry';

export interface CleanCategory { id: string; label: string; note: string; root: string }
export interface CleanScan { id: string; label: string; note: string; root: string; files: number; bytes: number; error?: string }
export interface MaintDeps {
  
  categories?: () => CleanCategory[];
  minAgeMs?: number;
  now?: () => number;
}

const DAY = 24 * 3600_000;

export function defaultCategories(env: NodeJS.ProcessEnv = process.env): CleanCategory[] {
  const out: CleanCategory[] = [];
  if (env.TEMP) out.push({ id: 'user-temp', label: 'Fichiers temporaires de l’utilisateur', note: 'Créés par les programmes ; ceux de plus de 24 h et non utilisés sont supprimables.', root: env.TEMP });
  if (env.SystemRoot) out.push({ id: 'win-temp', label: 'Fichiers temporaires de Windows', note: 'Dossier Windows\\Temp (droits administrateur parfois requis).', root: join(env.SystemRoot, 'Temp') });
  if (env.LOCALAPPDATA) {
    out.push({ id: 'crash-dumps', label: 'Rapports de plantage', note: 'Vidages mémoire des programmes plantés.', root: join(env.LOCALAPPDATA, 'CrashDumps') });
    out.push({ id: 'd3d-cache', label: 'Cache de shaders DirectX', note: 'Reconstruit automatiquement par les jeux (1er lancement un peu plus long).', root: join(env.LOCALAPPDATA, 'D3DSCache') });
  }
  return out;
}


export async function walk(root: string, minAge: number, now: number): Promise<{ path: string; size: number }[]> {
  const out: { path: string; size: number }[] = [];
  const rec = async (dir: string, depth: number): Promise<void> => {
    if (depth > 12) return;
    let ents;
    try {
      ents = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      const p = join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) await rec(p, depth + 1);
      else if (e.isFile()) {
        try {
          const st = await fs.lstat(p);
          if (now - Math.max(st.mtimeMs, st.atimeMs) >= minAge) out.push({ path: p, size: st.size });
        } catch {
          
        }
      }
    }
  };
  await rec(root, 0);
  return out;
}

const inside = (root: string, p: string): boolean => {
  const r = relative(resolve(root), resolve(p));
  return !!r && !r.startsWith('..') && !r.includes(`..${sep}`) && !/^[a-z]:/i.test(r);
};

export function registerMaintenanceModule(reg: Registry, deps: MaintDeps = {}): void {
  const { logger, confirm } = reg.services;
  const cats = deps.categories ?? (() => defaultCategories());
  const minAge = deps.minAgeMs ?? DAY;
  const now = deps.now ?? Date.now;

  reg.handle('maint:scan', null, async (): Promise<CleanScan[]> =>
    Promise.all(
      cats().map(async (c) => {
        try {
          await fs.access(c.root);
          const files = await walk(c.root, minAge, now());
          return { ...c, files: files.length, bytes: files.reduce((n, f) => n + f.size, 0) };
        } catch {
          return { ...c, files: 0, bytes: 0, error: 'Dossier introuvable ou inaccessible.' };
        }
      }),
    ),
  );

  reg.handle('maint:clean', z.object({ ids: z.array(z.string().max(40)).min(1).max(10) }), async ({ ids }) => {
    const chosen = cats().filter((c) => ids.includes(c.id));
    if (chosen.length === 0) throw new Error('Aucune catégorie valide.');
    const scans = await Promise.all(chosen.map(async (c) => ({ c, files: await walk(c.root, minAge, now()).catch(() => []) })));
    const total = scans.reduce((n, s) => n + s.files.length, 0);
    const bytes = scans.reduce((n, s) => n + s.files.reduce((m, f) => m + f.size, 0), 0);
    if (total === 0) return { deleted: 0, freedBytes: 0, failed: 0 };
    const ok = await confirm({
      title: 'Nettoyer les fichiers temporaires',
      message: `Supprimer définitivement ${total} fichier(s) (${(bytes / 1048576).toFixed(1)} Mo) dans : ${chosen.map((c) => c.label).join(', ')} ?`,
      detail: 'Seuls des fichiers temporaires de plus de 24 h situés dans ces dossiers sont supprimés. Les fichiers utilisés par un programme sont ignorés. Aucun document personnel n’est concerné.',
      danger: true,
    });
    if (!ok) return null;
    let deleted = 0, freed = 0, failed = 0;
    for (const { c, files } of scans) {
      for (const f of files) {
        if (!inside(c.root, f.path)) continue; // garde-fou : jamais hors du dossier de la catégorie
        try {
          await fs.unlink(f.path);
          deleted++;
          freed += f.size;
        } catch {
          failed++;
        }
      }
    }
    logger.audit('maintenance', `Nettoyage : ${deleted} fichier(s), ${(freed / 1048576).toFixed(1)} Mo libérés (${failed} ignorés) — ${chosen.map((c) => c.id).join(', ')}`);
    return { deleted, freedBytes: freed, failed };
  });
}

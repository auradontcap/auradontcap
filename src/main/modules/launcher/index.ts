import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import type { Game, GameScanReport } from '../../../shared/types';
import type { Registry } from '../../core/registry';
import { JsonStore } from '../../core/store';
import { isLaunchablePath, splitArgs } from './parsers';
import { scanGames } from './scan';

type Meta = { favorite: boolean; hidden: boolean; lastPlayed: number | null; launches: number; playMs: number; sessions: number };
const META0: Meta = { favorite: false, hidden: false, lastPlayed: null, launches: 0, playMs: 0, sessions: 0 };
type Stored = Omit<Game, 'favorite' | 'hidden' | 'lastPlayed' | 'launches' | 'playMs' | 'sessions'>;
interface State {
  detected: Stored[];
  manual: Stored[];
  meta: Record<string, Meta>;
  report: GameScanReport | null;
  extraSteamRoots: string[];
}

export interface LauncherDeps {
  
  openExternal: (url: string) => Promise<void>;
  
  spawnGame?: (exe: string, args: string[], cwd: string) => void;
}


function steamPathFromRegistry(): Promise<string | null> {
  if (process.platform !== 'win32') return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], { windowsHide: true, timeout: 5000 }, (err, out) => {
      const m = !err && /SteamPath\s+REG_SZ\s+(.+)/i.exec(out);
      resolve(m ? m[1]!.trim().replace(/\//g, '\\') : null);
    });
  });
}

export interface LauncherApi {
  launch: (id: string) => Promise<void>;
  
  startPlaytime: (listPaths: () => Promise<string[]>, intervalMs?: number, now?: () => number, onActive?: (ids: string[]) => void) => { stop: () => void; tick: () => Promise<void> };
}

const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase();

export function runningGameIds(games: Pick<Game, 'id' | 'installDir' | 'exe'>[], procPaths: string[]): string[] {
  const paths = procPaths.filter(Boolean).map(norm);
  return games
    .filter((g) => {
      const dir = g.installDir ? norm(g.installDir).replace(/\/+$/, '') + '/' : null;
      const exe = g.exe ? norm(g.exe) : null;
      return paths.some((p) => (dir && p.startsWith(dir)) || (exe && p === exe));
    })
    .map((g) => g.id);
}

export function registerLauncherModule(reg: Registry, deps: LauncherDeps): LauncherApi {
  const { logger, paths } = reg.services;
  const store = new JsonStore<State>(join(paths.data, 'games.json'), { detected: [], manual: [], meta: {}, report: null, extraSteamRoots: [] });
  const metaOf = (id: string): Meta => ({ ...META0, ...store.get().meta[id] });
  const touch = (id: string, fn: (m: Meta) => void) =>
    store.update((d) => {
      const m = { ...META0, ...d.meta[id] };
      fn(m);
      d.meta[id] = m;
    });
  const all = (): Game[] =>
    [...store.get().detected, ...store.get().manual].map((g) => ({ ...g, ...metaOf(g.id) })).sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.name.localeCompare(b.name, 'fr'));
  const find = (id: string): Game => {
    const g = all().find((x) => x.id === id);
    if (!g) throw new Error('Jeu introuvable.');
    return g;
  };

  reg.handle('game:list', null, () => ({ games: all(), report: store.get().report, extraSteamRoots: store.get().extraSteamRoots }));

  reg.handle('game:scan', z.object({ extraSteamRoots: z.array(z.string().max(500)).max(10).optional() }), async ({ extraSteamRoots }) => {
    if (extraSteamRoots) store.update((d) => void (d.extraSteamRoots = extraSteamRoots));
    const roots = new Set<string>(store.get().extraSteamRoots);
    const reg1 = await steamPathFromRegistry();
    if (reg1) roots.add(reg1);
    for (const p of ['C:\\Program Files (x86)\\Steam', 'C:\\Program Files\\Steam']) roots.add(p);
    const epicDir = process.platform === 'win32' ? join(process.env.ProgramData ?? 'C:\\ProgramData', 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests') : null;
    const { games, report } = await scanGames({ steamRoots: [...roots], epicDir });
    store.update((d) => {
      d.detected = games;
      d.report = report;
    });
    logger.info('launcher', `Analyse des bibliothèques : ${report.found.steam} Steam, ${report.found.epic} Epic`);
    return { games: all(), report };
  });

  reg.handle(
    'game:save',
    z.object({ id: z.string().optional(), name: z.string().trim().min(1).max(120), exe: z.string().max(500), args: z.string().max(500) }),
    async (i) => {
      if (!isLaunchablePath(i.exe)) throw new Error('Chemin invalide : indique un fichier .exe ou .lnk avec son chemin complet (ex. C:\\Jeux\\jeu.exe).');
      if (!(await stat(i.exe).then((s) => s.isFile(), () => false))) throw new Error('Ce fichier n’existe pas.');
      const id = i.id ?? `manual:${randomUUID()}`;
      store.update((d) => {
        const g: Stored = { id, source: 'manual', name: i.name, installDir: dirname(i.exe), exe: i.exe, args: i.args, steamAppId: null, sizeBytes: null };
        const k = d.manual.findIndex((x) => x.id === id);
        if (k >= 0) d.manual[k] = g;
        else d.manual.push(g);
      });
      return find(id);
    },
  );

  reg.handle('game:remove', z.object({ id: z.string() }), ({ id }) => {
    const g = find(id);
    // Un jeu détecté ne peut pas être supprimé d'ici (il est installé) : on le masque. Aucun fichier du jeu n'est touché.
    if (g.source === 'manual') store.update((d) => void (d.manual = d.manual.filter((x) => x.id !== id)));
    else touch(id, (m) => void (m.hidden = true));
    return true;
  });

  reg.handle('game:flag', z.object({ id: z.string(), favorite: z.boolean().optional(), hidden: z.boolean().optional() }), ({ id, favorite, hidden }) => {
    find(id);
    touch(id, (m) => {
      if (favorite !== undefined) m.favorite = favorite;
      if (hidden !== undefined) m.hidden = hidden;
    });
    return true;
  });

  const launch = async (id: string): Promise<void> => {
    const g = find(id);
    if (g.source === 'steam') {
      if (!g.steamAppId || !/^\d+$/.test(g.steamAppId)) throw new Error('Identifiant Steam invalide.');
      await deps.openExternal(`steam://rungameid/${g.steamAppId}`);
    } else {
      if (!g.exe || !isLaunchablePath(g.exe)) throw new Error('Aucun exécutable valide pour ce jeu.');
      if (!(await stat(g.exe).then((s) => s.isFile(), () => false))) throw new Error('Exécutable introuvable : le jeu a peut-être été déplacé ou désinstallé.');
      const args = splitArgs(g.args);
      const cwd = dirname(g.exe);
      if (deps.spawnGame) deps.spawnGame(g.exe, args, cwd);
      else {
        
        const child = spawn(g.exe, args, { cwd, detached: true, stdio: 'ignore', windowsHide: false });
        child.on('error', (e) => logger.error('launcher', `Lancement de « ${g.name} » échoué : ${e.message}`));
        child.unref();
      }
    }
    touch(id, (m) => {
      m.lastPlayed = Date.now();
      m.launches++;
    });
    logger.info('launcher', `Lancement : ${g.name} (${g.source})`);
  };
  reg.handle('game:launch', z.object({ id: z.string() }), async ({ id }) => {
    await launch(id);
    return true;
  });

  const startPlaytime: LauncherApi['startPlaytime'] = (listPaths, intervalMs = 30_000, now = Date.now, onActive) => {
    let last = now();
    let active = new Set<string>();
    const tick = async (): Promise<void> => {
      const t = now();
      const dt = Math.min(t - last, intervalMs * 2); // un PC en veille ne compte pas comme du temps de jeu
      last = t;
      let ids: string[];
      try {
        ids = runningGameIds(all(), await listPaths());
      } catch {
        return;
      }
      for (const id of ids) {
        touch(id, (m) => {
          m.playMs += dt;
          if (!active.has(id)) m.sessions += 1;
        });
      }
      active = new Set(ids);
      onActive?.(ids);
    };
    const h = setInterval(() => void tick(), intervalMs);
    h.unref?.();
    return { stop: () => clearInterval(h), tick };
  };

  return { launch, startPlaytime };
}

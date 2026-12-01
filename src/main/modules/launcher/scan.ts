import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Game, GameScanReport } from '../../../shared/types';
import { parseAppManifest, parseEpicManifest, parseLibraryFolders } from './parsers';

export interface ScanOptions {
  steamRoots: string[];
  epicDir: string | null;
}

type Detected = Omit<Game, 'favorite' | 'hidden' | 'lastPlayed' | 'launches' | 'playMs' | 'sessions'>;

const exists = (p: string) => stat(p).then(() => true, () => false);
const readText = (p: string) => readFile(p, 'utf8').catch(() => null);


export async function scanGames(opt: ScanOptions): Promise<{ games: Detected[]; report: GameScanReport }> {
  const notes: string[] = [];
  const games: Detected[] = [];
  const libs = new Set<string>();
  const roots: string[] = [];

  for (const root of opt.steamRoots) {
    if (!(await exists(root))) continue;
    roots.push(root);
    libs.add(root);
    const vdf = await readText(join(root, 'steamapps', 'libraryfolders.vdf'));
    if (vdf) for (const l of parseLibraryFolders(vdf)) libs.add(l);
  }
  if (roots.length === 0) notes.push('Steam introuvable : ajoute le dossier Steam dans les réglages du lanceur ou ajoute tes jeux à la main.');

  const seen = new Set<string>();
  for (const lib of libs) {
    const dir = join(lib, 'steamapps');
    const files = await readdir(dir).catch(() => [] as string[]);
    for (const f of files.filter((x) => /^appmanifest_\d+\.acf$/i.test(x))) {
      const txt = await readText(join(dir, f));
      const app = txt ? parseAppManifest(txt) : null;
      if (!app || seen.has(app.appid)) continue;
      seen.add(app.appid);
      games.push({
        id: `steam:${app.appid}`, source: 'steam', name: app.name, installDir: app.installdir ? join(dir, 'common', app.installdir) : null,
        exe: null, args: '', steamAppId: app.appid, sizeBytes: app.sizeBytes,
      });
    }
  }
  const steamCount = games.length;

  let epicCount = 0;
  if (opt.epicDir && (await exists(opt.epicDir))) {
    for (const f of (await readdir(opt.epicDir).catch(() => [] as string[])).filter((x) => x.endsWith('.item'))) {
      const txt = await readText(join(opt.epicDir, f));
      const app = txt ? parseEpicManifest(txt) : null;
      if (!app) continue;
      const exe = app.exe ? join(app.installDir, app.exe) : null;
      if (!(await exists(app.installDir))) {
        notes.push(`Epic : « ${app.name} » est déclaré mais son dossier est introuvable (ignoré).`);
        continue;
      }
      games.push({ id: `epic:${app.appName}`, source: 'epic', name: app.name, installDir: app.installDir, exe, args: '', steamAppId: null, sizeBytes: null });
      epicCount++;
    }
  }
  return { games, report: { steamRoots: roots, libraries: [...libs], epicDir: opt.epicDir, found: { steam: steamCount, epic: epicCount }, notes } };
}

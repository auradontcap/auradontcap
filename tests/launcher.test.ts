import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Game } from '../src/shared/types';
import { Logger } from '../src/main/core/logger';
import { Registry } from '../src/main/core/registry';
import { registerLauncherModule } from '../src/main/modules/launcher';
import { isLaunchablePath, parseAppManifest, parseEpicManifest, parseLibraryFolders, parseVdf, splitArgs } from '../src/main/modules/launcher/parsers';
import { scanGames } from '../src/main/modules/launcher/scan';

const LIBS_NEW = `"libraryfolders"
{
	"0"
	{
		"path"		"C:\\\\Program Files (x86)\\\\Steam"
		"apps" { "730" "123" }
	}
	"1"
	{
		"path"		"D:\\\\SteamLibrary"
	}
}`;
const LIBS_OLD = `"LibraryFolders"\n{\n\t"TimeNextStatsReport"\t\t"1700000000"\n\t"1"\t\t"E:\\\\Jeux\\\\Steam"\n}`;
const acf = (id: string, name: string, dir: string, size = '1000') => `"AppState"\n{\n\t"appid"\t\t"${id}"\n\t"name"\t\t"${name}"\n\t"installdir"\t\t"${dir}"\n\t"SizeOnDisk"\t\t"${size}"\n}`;

describe('analyse VDF / manifestes', () => {
  it('lit les blocs imbriqués et les échappements', () => {
    const v = parseVdf('"a" { "b" "c\\\\d" "e" { "f" "g" } }');
    expect(v).toEqual({ a: { b: 'c\\d', e: { f: 'g' } } });
  });
  it('trouve les bibliothèques (nouveau et ancien format)', () => {
    expect(parseLibraryFolders(LIBS_NEW)).toEqual(['C:\\Program Files (x86)\\Steam', 'D:\\SteamLibrary']);
    expect(parseLibraryFolders(LIBS_OLD)).toEqual(['E:\\Jeux\\Steam']);
  });
  it('lit un jeu Steam et ignore les outils', () => {
    expect(parseAppManifest(acf('1245620', 'ELDEN RING', 'ELDEN RING', '5000'))).toEqual({ appid: '1245620', name: 'ELDEN RING', installdir: 'ELDEN RING', sizeBytes: 5000 });
    expect(parseAppManifest(acf('228980', 'Steamworks Common Redistributables', 'x'))).toBeNull();
    expect(parseAppManifest(acf('abc', 'Faux', 'x'))).toBeNull();
    expect(parseAppManifest('pas du vdf')).toBeNull();
  });
  it('lit un manifeste Epic valide et refuse le reste', () => {
    const ok = JSON.stringify({ AppName: 'Sugar', DisplayName: 'Fortnite', InstallLocation: 'D:\\Epic\\Fortnite', LaunchExecutable: 'FN.exe', AppCategories: ['public', 'games'] });
    expect(parseEpicManifest(ok)).toEqual({ appName: 'Sugar', name: 'Fortnite', installDir: 'D:\\Epic\\Fortnite', exe: 'FN.exe' });
    expect(parseEpicManifest(JSON.stringify({ AppName: 'DLC', DisplayName: 'x', InstallLocation: 'y', AppCategories: ['addons'] }))).toBeNull();
    expect(parseEpicManifest('{pas json')).toBeNull();
  });
  it('découpe les arguments sans shell', () => {
    expect(splitArgs('-windowed "-name=Mon Jeu" -fps 144')).toEqual(['-windowed', '-name=Mon Jeu', '-fps', '144']);
    expect(splitArgs('')).toEqual([]);
  });
  it('n’accepte que des .exe/.lnk à chemin absolu', () => {
    expect(isLaunchablePath('C:\\Jeux\\a.exe')).toBe(true);
    expect(isLaunchablePath('C:/Jeux/a.LNK')).toBe(true);
    for (const bad of ['a.exe', 'C:\\x\\script.bat', 'C:\\x\\a.exe.txt', '\\\\srv\\share\\a.exe', 'cmd /c calc']) expect(isLaunchablePath(bad)).toBe(false);
  });
});

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'aura-game-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('scan réel de dossiers', () => {
  it('trouve les jeux de plusieurs bibliothèques Steam et ceux d’Epic', async () => {
    const steam = join(dir, 'Steam');
    const lib2 = join(dir, 'Lib2');
    for (const r of [steam, lib2]) mkdirSync(join(r, 'steamapps'), { recursive: true });
    writeFileSync(join(steam, 'steamapps', 'libraryfolders.vdf'), `"libraryfolders" { "0" { "path" "${steam.replace(/\\/g, '\\\\')}" } "1" { "path" "${lib2.replace(/\\/g, '\\\\')}" } }`);
    writeFileSync(join(steam, 'steamapps', 'appmanifest_10.acf'), acf('10', 'Counter-Strike', 'cs'));
    writeFileSync(join(lib2, 'steamapps', 'appmanifest_20.acf'), acf('20', 'Team Fortress', 'tf'));
    writeFileSync(join(steam, 'steamapps', 'appmanifest_228980.acf'), acf('228980', 'Steamworks Common Redistributables', 'sw'));
    const epic = join(dir, 'Manifests');
    const inst = join(dir, 'EpicGame');
    mkdirSync(epic);
    mkdirSync(inst);
    writeFileSync(join(epic, 'a.item'), JSON.stringify({ AppName: 'X', DisplayName: 'Jeu Epic', InstallLocation: inst, LaunchExecutable: 'g.exe' }));
    writeFileSync(join(epic, 'b.item'), JSON.stringify({ AppName: 'Y', DisplayName: 'Fantôme', InstallLocation: join(dir, 'absent'), LaunchExecutable: 'g.exe' }));

    const r = await scanGames({ steamRoots: [steam, join(dir, 'nope')], epicDir: epic });
    expect(r.games.map((g) => g.name).sort()).toEqual(['Counter-Strike', 'Jeu Epic', 'Team Fortress']);
    expect(r.report.found).toEqual({ steam: 2, epic: 1 });
    expect(r.report.notes.some((n) => n.includes('Fantôme'))).toBe(true);
  });
  it('signale honnêtement l’absence de Steam', async () => {
    const r = await scanGames({ steamRoots: [join(dir, 'absent')], epicDir: null });
    expect(r.games).toEqual([]);
    expect(r.report.notes[0]).toMatch(/Steam introuvable/);
  });
});

describe('module lanceur', () => {
  const mk = () => {
    const openExternal = vi.fn(async () => undefined);
    const reg = new Registry({ logger: new Logger(join(dir, 'logs')), paths: { data: dir }, emit: () => undefined, confirm: async () => true });
    const api = registerLauncherModule(reg, { openExternal });
    return { reg, openExternal, api };
  };
  const seedSteam = async (reg: Registry) => {
    const steam = join(dir, 'S');
    mkdirSync(join(steam, 'steamapps'), { recursive: true });
    writeFileSync(join(steam, 'steamapps', 'appmanifest_730.acf'), acf('730', 'CS2', 'cs2'));
    await reg.invoke('game:scan', { extraSteamRoots: [steam] });
  };
  it('analyse, lance via steam:// et compte les lancements', async () => {
    const { reg, openExternal } = mk();
    await seedSteam(reg);
    const list = ((await reg.invoke('game:list')) as { data: { games: Game[] } }).data.games;
    expect(list.map((g) => g.id)).toContain('steam:730');
    expect(((await reg.invoke('game:launch', { id: 'steam:730' })) as { ok: boolean }).ok).toBe(true);
    expect(openExternal).toHaveBeenCalledWith('steam://rungameid/730');
    const after = ((await reg.invoke('game:list')) as { data: { games: Game[] } }).data.games.find((g) => g.id === 'steam:730')!;
    expect(after.launches).toBe(1);
    expect(after.lastPlayed).not.toBeNull();
  });
  it('favori et masquage persistent ; un jeu détecté est masqué, pas supprimé', async () => {
    const { reg } = mk();
    await seedSteam(reg);
    await reg.invoke('game:flag', { id: 'steam:730', favorite: true });
    await reg.invoke('game:remove', { id: 'steam:730' });
    const g = ((await mk().reg.invoke('game:list')) as { data: { games: Game[] } }).data.games.find((x) => x.id === 'steam:730')!;
    expect(g.favorite).toBe(true);
    expect(g.hidden).toBe(true);
  });
  it('refuse un exécutable invalide ou inexistant', async () => {
    const { reg } = mk();
    for (const exe of ['calc.exe', 'C:\\x\\run.bat', 'C:\\inexistant\\jeu.exe']) {
      const r = (await reg.invoke('game:save', { name: 'X', exe, args: '' })) as { ok: boolean };
      expect(r.ok).toBe(false);
    }
  });
  it('refuse de lancer un jeu inconnu', async () => {
    expect(((await mk().reg.invoke('game:launch', { id: 'steam:1' })) as { ok: boolean }).ok).toBe(false);
  });
});

import { runningGameIds } from '../src/main/modules/launcher';
describe('temps de jeu : détection des processus', () => {
  const games = [
    { id: 'a', installDir: 'C:\\Steam\\steamapps\\common\\Hades', exe: null },
    { id: 'b', installDir: 'C:\\Steam\\steamapps\\common\\Hades II', exe: null },
    { id: 'c', installDir: null, exe: 'D:\\Jeux\\perso\\game.exe' },
  ];
  it('associe un processus au bon jeu (frontière de dossier, casse ignorée)', () => {
    expect(runningGameIds(games, ['c:\\steam\\STEAMAPPS\\common\\Hades\\Hades.exe'])).toEqual(['a']);
    expect(runningGameIds(games, ['C:\\Steam\\steamapps\\common\\Hades II\\x.exe'])).toEqual(['b']);
  });
  it('reconnaît un jeu manuel par son exécutable, ignore les chemins vides ou étrangers', () => {
    expect(runningGameIds(games, ['', 'D:\\Jeux\\perso\\game.exe', 'C:\\Windows\\explorer.exe'])).toEqual(['c']);
    expect(runningGameIds(games, ['C:\\Steam\\steam.exe'])).toEqual([]);
  });
});

describe('temps de jeu : callback onActive', () => {
  it('signale les jeux en cours puis une liste vide quand ils s’arrêtent', async () => {
    const reg = new Registry({ logger: new Logger(join(dir, 'logs')), paths: { data: dir }, emit: () => undefined, confirm: async () => true });
    const api = registerLauncherModule(reg, { openExternal: async () => undefined });
    const steam = join(dir, 'S');
    mkdirSync(join(steam, 'steamapps'), { recursive: true });
    writeFileSync(join(steam, 'steamapps', 'appmanifest_730.acf'), acf('730', 'CS2', 'cs2'));
    await reg.invoke('game:scan', { extraSteamRoots: [steam] });
    const g = ((await reg.invoke('game:list')) as { data: { games: Game[] } }).data.games[0]!;
    let paths: string[] = [join(g.installDir!, 'cs2.exe')];
    const seen: string[][] = [];
    const pt = api.startPlaytime(async () => paths, 1_000_000, Date.now, (ids) => seen.push(ids));
    await pt.tick();
    paths = [];
    await pt.tick();
    pt.stop();
    expect(seen).toEqual([[g.id], []]);
  });
});

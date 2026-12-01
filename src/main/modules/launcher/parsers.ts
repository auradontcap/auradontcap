
export type Vdf = { [k: string]: string | Vdf };

export function parseVdf(text: string): Vdf {
  const tokens: string[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|([{}])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) tokens.push(m[2] ?? (m[1] ?? '').replace(/\\(.)/g, (_, c: string) => (c === 'n' ? '\n' : c === 't' ? '\t' : c)));
  let i = 0;
  const block = (): Vdf => {
    const out: Vdf = {};
    while (i < tokens.length) {
      const key = tokens[i++]!;
      if (key === '}') return out;
      if (key === '{') continue;
      const next = tokens[i];
      if (next === '{') {
        i++;
        out[key] = block();
      } else if (next !== undefined) {
        out[key] = next;
        i++;
      }
    }
    return out;
  };
  return block();
}

const asObj = (v: string | Vdf | undefined): Vdf | undefined => (v && typeof v === 'object' ? v : undefined);


export function parseLibraryFolders(text: string): string[] {
  const all = parseVdf(text);
  
  const root = asObj(all[Object.keys(all).find((k) => k.toLowerCase() === 'libraryfolders') ?? '']) ?? {};
  const out: string[] = [];
  for (const v of Object.values(root)) {
    if (typeof v === 'string') {
      if (/[\\/]/.test(v)) out.push(v);
    } else if (typeof v.path === 'string') out.push(v.path);
  }
  return out;
}

export interface SteamApp {
  appid: string;
  name: string;
  installdir: string;
  sizeBytes: number | null;
}

const NOT_GAMES = /^(Steamworks Common Redistributables|Steam Linux Runtime|Proton\b|Steam Controller Configs)/i;

export function parseAppManifest(text: string): SteamApp | null {
  const s = asObj(parseVdf(text)['AppState']);
  if (!s || typeof s.appid !== 'string' || typeof s.name !== 'string' || !/^\d+$/.test(s.appid)) return null;
  if (NOT_GAMES.test(s.name)) return null;
  const size = typeof s.SizeOnDisk === 'string' ? Number(s.SizeOnDisk) : NaN;
  return { appid: s.appid, name: s.name, installdir: typeof s.installdir === 'string' ? s.installdir : '', sizeBytes: Number.isFinite(size) && size > 0 ? size : null };
}

export interface EpicApp {
  appName: string;
  name: string;
  installDir: string;
  exe: string | null;
}


export function parseEpicManifest(text: string): EpicApp | null {
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
  const s = (k: string) => (typeof j[k] === 'string' ? (j[k] as string) : '');
  if (!s('DisplayName') || !s('InstallLocation') || !s('AppName')) return null;
  if (Array.isArray(j.AppCategories) && !j.AppCategories.includes('games')) return null;
  return { appName: s('AppName'), name: s('DisplayName'), installDir: s('InstallLocation'), exe: s('LaunchExecutable') || null };
}


export function splitArgs(line: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) out.push(m[1] ?? m[2] ?? '');
  return out;
}


export const isLaunchablePath = (p: string): boolean => /^[a-zA-Z]:[\\/]/.test(p) && /\.(exe|lnk)$/i.test(p) && !p.includes('\0');

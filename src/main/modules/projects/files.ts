import { lstat, readdir } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, posix, win32 } from 'node:path';
import type { DirListing, FileEntry, FileScan } from '../../../shared/types';


const PROTECTED = [
  'c:\\windows', 'c:\\program files', 'c:\\program files (x86)', 'c:\\programdata', 'c:\\$recycle.bin', 'c:\\system volume information',
  '/bin', '/boot', '/dev', '/etc', '/lib', '/proc', '/sbin', '/sys', '/usr', '/var', '/root',
];
const RISKY_EXT = /\.(exe|msi|bat|cmd|com|scr|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|lnk|reg|jar|dll|cpl)$/i;

export const isSafePath = (p: string): boolean => typeof p === 'string' && p.length > 0 && p.length < 1024 && !p.includes('\0') && isAbsolute(p);
export const isRiskyFile = (p: string): boolean => RISKY_EXT.test(p);


export function isProtectedPath(p: string, home: string): boolean {
  
  const api = /^[a-zA-Z]:[\\/]/.test(p) ? win32 : posix;
  const r = api.resolve(p);
  const low = r.toLowerCase().replace(/\//g, '\\');
  if (api.parse(r).root === r) return true;
  if (api.resolve(home).toLowerCase() === r.toLowerCase()) return true;
  return PROTECTED.some((x) => low === x || low.startsWith(x + '\\') || r === x || r.startsWith(x + '/'));
}

const toEntry = async (full: string, name: string): Promise<FileEntry | null> => {
  try {
    const st = await lstat(full);
    return { name, path: full, dir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, mtime: st.mtimeMs };
  } catch {
    return null;
  }
};

export async function listDir(path: string, limit = 5000): Promise<DirListing> {
  if (!isSafePath(path)) throw new Error('Chemin invalide.');
  const names = await readdir(path);
  const slice = names.slice(0, limit);
  const entries = (await Promise.all(slice.map((n) => toEntry(join(path, n), n)))).filter((e): e is FileEntry => e !== null);
  entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, 'fr', { numeric: true }));
  const up = dirname(path);
  return { path, parent: up === path ? null : up, entries, truncated: names.length > limit };
}

interface WalkOpts {
  maxDepth: number;
  maxVisited: number;
  deadlineMs: number;
}


async function walk(root: string, opt: WalkOpts, onFile: (e: FileEntry) => void | 'stop'): Promise<{ visited: number; truncated: boolean }> {
  if (!isSafePath(root)) throw new Error('Chemin invalide.');
  const t0 = Date.now();
  let visited = 0;
  let truncated = false;
  const stack: [string, number][] = [[root, 0]];
  while (stack.length) {
    const [dir, depth] = stack.pop()!;
    if (Date.now() - t0 > opt.deadlineMs || visited >= opt.maxVisited) {
      truncated = true;
      break;
    }
    let items;
    try {
      items = await readdir(dir, { withFileTypes: true });
    } catch {
      continue; 
    }
    for (const it of items) {
      if (it.isSymbolicLink()) continue;
      visited++;
      const full = join(dir, it.name);
      if (it.isDirectory()) {
        if (depth < opt.maxDepth) stack.push([full, depth + 1]);
        else truncated = true;
        continue;
      }
      const e = await toEntry(full, it.name);
      if (e && onFile(e) === 'stop') return { visited, truncated: true };
    }
  }
  return { visited, truncated };
}

export async function searchFiles(root: string, query: string, max = 200): Promise<FileScan> {
  const q = query.trim().toLowerCase();
  if (q.length < 2) throw new Error('Saisis au moins 2 caractères.');
  const t0 = Date.now();
  const files: FileEntry[] = [];
  const r = await walk(root, { maxDepth: 8, maxVisited: 300_000, deadlineMs: 20_000 }, (e) => {
    if (e.name.toLowerCase().includes(q)) files.push(e);
    if (files.length >= max) return 'stop';
  });
  return { files, truncated: r.truncated, visited: r.visited, ms: Date.now() - t0 };
}

export async function largestFiles(root: string, top = 50): Promise<FileScan> {
  const t0 = Date.now();
  let files: FileEntry[] = [];
  const r = await walk(root, { maxDepth: 10, maxVisited: 400_000, deadlineMs: 30_000 }, (e) => {
    files.push(e);
    if (files.length > top * 8) files = files.sort((a, b) => b.size - a.size).slice(0, top);
  });
  files = files.sort((a, b) => b.size - a.size).slice(0, top);
  return { files, truncated: r.truncated, visited: r.visited, ms: Date.now() - t0 };
}

export const label = (p: string): string => basename(p) || p;

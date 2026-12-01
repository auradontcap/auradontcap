import { isAbsolute, relative, resolve, sep } from 'node:path';



export interface ParsedNote {
  title: string;
  links: string[];
  tags: string[];
}

const CODE = /```[\s\S]*?```|`[^`\n]*`/g;

export function parseNote(content: string, fileName: string): ParsedNote {
  const body = content.replace(CODE, ' ');
  const links = new Set<string>();
  for (const m of body.matchAll(/\[\[([^\]\n|#]+)(?:#[^\]\n|]*)?(?:\|[^\]\n]*)?\]\]/g)) {
    const t = m[1]!.trim();
    if (t) links.add(t);
  }
  const tags = new Set<string>();
  for (const m of body.matchAll(/(?:^|[\s(])#([\p{L}\p{N}_][\p{L}\p{N}_/-]*)/gu)) tags.add(m[1]!.toLowerCase());
  const h1 = /^#\s+(.+)$/m.exec(content);
  return { title: (h1?.[1] ?? fileName.replace(/\.md$/i, '')).trim().slice(0, 200), links: [...links], tags: [...tags] };
}

const key = (s: string) => s.replace(/\\/g, '/').replace(/\.md$/i, '').toLowerCase();

/** Résout [[cible]] vers un chemin de note : chemin exact, sinon nom de fichier (insensible à la casse). */
export function resolveLink(target: string, paths: string[]): string | null {
  const t = key(target);
  const exact = paths.find((p) => key(p) === t);
  if (exact) return exact;
  const byName = paths.filter((p) => key(p).split('/').pop() === t.split('/').pop());
  return byName.length === 1 || (byName.length > 1 && !t.includes('/')) ? byName[0]! : null;
}

export interface GraphNode { id: string; title: string; links: number; tags: string[]; folder: string }
export interface GraphEdge { from: string; to: string }

export function buildGraph(notes: { path: string; title: string; links: string[]; tags: string[] }[]): { nodes: GraphNode[]; edges: GraphEdge[]; unresolved: number } {
  const paths = notes.map((n) => n.path);
  const edges: GraphEdge[] = [];
  const seen = new Set<string>();
  let unresolved = 0;
  for (const n of notes) {
    for (const l of n.links) {
      const to = resolveLink(l, paths);
      if (!to) {
        unresolved++;
        continue;
      }
      if (to === n.path || seen.has(`${n.path}>${to}`)) continue;
      seen.add(`${n.path}>${to}`);
      edges.push({ from: n.path, to });
    }
  }
  const deg = new Map<string, number>();
  for (const e of edges) {
    deg.set(e.from, (deg.get(e.from) ?? 0) + 1);
    deg.set(e.to, (deg.get(e.to) ?? 0) + 1);
  }
  return {
    nodes: notes.map((n) => ({ id: n.path, title: n.title, links: deg.get(n.path) ?? 0, tags: n.tags, folder: n.path.includes('/') ? n.path.split('/')[0]! : '' })),
    edges,
    unresolved,
  };
}

/** Chemin relatif de note (séparateur /) confiné au coffre : refuse « .. », chemins absolus et autre extension que .md. */
export function safeNotePath(root: string, rel: string): string {
  const clean = rel.replace(/\\/g, '/');
  if (!clean || clean.includes('\0') || isAbsolute(clean) || /^[a-z]:/i.test(clean) || !/\.md$/i.test(clean)) throw new Error('Chemin de note invalide (un fichier .md dans le coffre est attendu).');
  if (clean.split('/').some((s) => s === '..' || s === '' || s.startsWith('.'))) throw new Error('Chemin de note refusé.');
  const full = resolve(root, clean);
  const back = relative(resolve(root), full);
  if (back.startsWith('..') || isAbsolute(back) || back.split(sep)[0] === '..') throw new Error('Chemin hors du coffre refusé.');
  return full;
}

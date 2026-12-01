import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/main/core/logger';
import { Registry } from '../src/main/core/registry';
import { registerKnowledgeModule } from '../src/main/modules/knowledge';
import { buildGraph, parseNote, resolveLink, safeNotePath } from '../src/main/modules/knowledge/parse';

describe('analyse des notes', () => {
  it('extrait liens (alias, titre de section), étiquettes et titre, en ignorant le code', () => {
    const p = parseNote('# Mon titre\nVoir [[Alpha]], [[Dossier/Beta|autre nom]] et [[Gamma#Section]] #idée #projet/x\n`[[Code]] #pas-un-tag`\n```\n[[Bloc]]\n```', 'n.md');
    expect(p.title).toBe('Mon titre');
    expect(p.links).toEqual(['Alpha', 'Dossier/Beta', 'Gamma']);
    expect(p.tags).toEqual(['idée', 'projet/x']);
  });
  it('titre = nom du fichier sans H1', () => expect(parseNote('texte', 'Idées.md').title).toBe('Idées'));
  it('résout les liens par chemin ou nom, sans casse', () => {
    const paths = ['Alpha.md', 'Dossier/Beta.md'];
    expect(resolveLink('alpha', paths)).toBe('Alpha.md');
    expect(resolveLink('beta', paths)).toBe('Dossier/Beta.md');
    expect(resolveLink('Dossier/Beta', paths)).toBe('Dossier/Beta.md');
    expect(resolveLink('absent', paths)).toBeNull();
  });
  it('construit le graphe : arêtes uniques, liens non résolus comptés, degré par note', () => {
    const g = buildGraph([
      { path: 'a.md', title: 'a', links: ['b', 'b', 'zzz', 'a'], tags: [] },
      { path: 'b.md', title: 'b', links: ['a'], tags: ['x'] },
    ]);
    expect(g.edges).toHaveLength(2);
    expect(g.unresolved).toBe(1);
    expect(g.nodes.find((n) => n.id === 'a.md')!.links).toBe(2);
  });
});

describe('confinement des chemins', () => {
  it('refuse sortie du coffre, chemins absolus, fichiers cachés et autres extensions', () => {
    for (const bad of ['../x.md', 'a/../../x.md', '/etc/x.md', 'C:\\x.md', 'x.txt', '.secret.md', 'a//b.md', '']) expect(() => safeNotePath('/vault', bad)).toThrow();
    expect(safeNotePath('/vault', 'sub/ok.md')).toMatch(/ok\.md$/);
  });
});

describe('module coffre', () => {
  let dir: string;
  let vaultDir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'aura-kb-'));
    vaultDir = join(dir, 'coffre');
    mkdirSync(join(vaultDir, 'sub'), { recursive: true });
    writeFileSync(join(vaultDir, 'A.md'), '# A\nvers [[B]] #t');
    writeFileSync(join(vaultDir, 'sub', 'B.md'), 'retour [[A]]');
    writeFileSync(join(vaultDir, 'ignore.txt'), 'x');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const mk = (answer = true) => {
    const trash = vi.fn(async () => undefined);
    const reg = new Registry({ logger: new Logger(join(dir, 'logs')), paths: { data: join(dir, 'data') }, emit: () => undefined, confirm: async () => answer });
    registerKnowledgeModule(reg, { home: '/home/u', trash });
    return { reg, trash };
  };
  type R<T> = { ok: boolean; data: T; error?: string };
  it('indexe, lit, écrit, crée, recherche et construit le graphe', async () => {
    const { reg } = mk();
    expect(((await reg.invoke('kb:list', null)) as R<unknown>).ok).toBe(false); 
    expect(((await reg.invoke('kb:set', { dir: vaultDir })) as R<{ exists: boolean }>).data.exists).toBe(true);
    const list = ((await reg.invoke('kb:list', null)) as R<{ notes: { path: string }[] }>).data.notes.map((n) => n.path).sort();
    expect(list).toEqual(['A.md', 'sub/B.md']);
    const g = ((await reg.invoke('kb:graph', null)) as R<{ edges: unknown[] }>).data;
    expect(g.edges).toHaveLength(2);
    expect(((await reg.invoke('kb:read', { path: 'A.md' })) as R<string>).data).toContain('[[B]]');
    await reg.invoke('kb:write', { path: 'A.md', content: '# A\nnouveau [[C]]' });
    expect(((await reg.invoke('kb:create', { path: 'Dossier/C.md' })) as R<string>).data).toBe('Dossier/C.md');
    expect(((await reg.invoke('kb:create', { path: 'Dossier/C.md' })) as R<unknown>).ok).toBe(false);
    const hits = ((await reg.invoke('kb:search', { q: 'nouveau' })) as R<{ path: string }[]>).data;
    expect(hits.map((h) => h.path)).toEqual(['A.md']);
    expect(((await reg.invoke('kb:read', { path: '../x.md' })) as R<unknown>).ok).toBe(false);
  });
  it('suppression : corbeille seulement après confirmation', async () => {
    const no = mk(false);
    await no.reg.invoke('kb:set', { dir: vaultDir });
    expect(((await no.reg.invoke('kb:delete', { path: 'A.md' })) as R<boolean>).data).toBe(false);
    expect(no.trash).not.toHaveBeenCalled();
    const yes = mk(true);
    await yes.reg.invoke('kb:set', { dir: vaultDir });
    expect(((await yes.reg.invoke('kb:delete', { path: 'A.md' })) as R<boolean>).data).toBe(true);
    expect(yes.trash).toHaveBeenCalledOnce();
  });
  it('refuse un dossier système comme coffre', async () => {
    const { reg } = mk();
    expect(((await reg.invoke('kb:set', { dir: '/etc' })) as R<unknown>).ok).toBe(false);
  });
});

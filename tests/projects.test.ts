import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DirListing, FileScan, Project } from '../src/shared/types';
import { Logger } from '../src/main/core/logger';
import { Registry } from '../src/main/core/registry';
import { isProtectedPath, isRiskyFile, isSafePath, largestFiles, listDir, searchFiles } from '../src/main/modules/projects/files';
import { registerProjectsModule } from '../src/main/modules/projects';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aura-proj-'));
  mkdirSync(join(dir, 'sub', 'deep'), { recursive: true });
  writeFileSync(join(dir, 'a.txt'), 'x'.repeat(10));
  writeFileSync(join(dir, 'sub', 'rapport-final.docx'), 'x'.repeat(500));
  writeFileSync(join(dir, 'sub', 'deep', 'gros.bin'), 'x'.repeat(5000));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('garde-fous chemins', () => {
  it('refuse les chemins relatifs, vides ou avec NUL', () => {
    for (const p of ['', 'a/b', '..\\x', 'C:\\ok\0']) expect(isSafePath(p)).toBe(false);
    expect(isSafePath(dir)).toBe(true);
  });
  it('protège racines, système et dossier personnel', () => {
    expect(isProtectedPath('/', '/home/u')).toBe(true);
    expect(isProtectedPath('/etc/passwd', '/home/u')).toBe(true);
    expect(isProtectedPath('C:\\Windows\\System32', 'C:\\Users\\u')).toBe(true);
    expect(isProtectedPath('C:\\Program Files\\App', 'C:\\Users\\u')).toBe(true);
    expect(isProtectedPath('C:\\Users\\u', 'C:\\Users\\u')).toBe(true);
    expect(isProtectedPath(join(dir, 'a.txt'), '/home/u')).toBe(false);
  });
  it('repère les fichiers exécutables', () => {
    for (const f of ['a.exe', 'x.BAT', 'y.ps1', 'z.lnk']) expect(isRiskyFile(f)).toBe(true);
    for (const f of ['a.txt', 'photo.png', 'doc.pdf']) expect(isRiskyFile(f)).toBe(false);
  });
});

describe('explorateur réel', () => {
  it('liste dossiers d’abord puis fichiers, avec parent', async () => {
    const l = await listDir(dir);
    expect(l.entries.map((e) => e.name)).toEqual(['sub', 'a.txt']);
    expect(l.entries[1]?.size).toBe(10);
    expect(l.parent).not.toBeNull();
  });
  it('cherche par nom en profondeur, sans tenir compte de la casse', async () => {
    const r = await searchFiles(dir, 'RAPPORT');
    expect(r.files.map((f) => f.name)).toEqual(['rapport-final.docx']);
    await expect(searchFiles(dir, 'a')).rejects.toThrow(/2 caractères/);
  });
  it('trie les plus gros fichiers et ignore les liens symboliques', async () => {
    try {
      symlinkSync(join(dir, 'sub'), join(dir, 'lien'));
    } catch {
      
    }
    const r = await largestFiles(dir, 2);
    expect(r.files.map((f) => f.name)).toEqual(['gros.bin', 'rapport-final.docx']);
    expect(r.files.filter((f) => f.name === 'gros.bin')).toHaveLength(1);
  });
});

describe('module projets / fichiers', () => {
  const mk = (confirmAnswer = true) => {
    const deps = { places: () => [], home: '/home/u', openPath: vi.fn(async () => ''), reveal: vi.fn(), trash: vi.fn(async () => undefined) };
    const confirm = vi.fn(async () => confirmAnswer);
    const reg = new Registry({ logger: new Logger(join(dir, 'logs')), paths: { data: join(dir, 'data') }, emit: () => undefined, confirm });
    registerProjectsModule(reg, deps);
    return { reg, deps, confirm };
  };
  it('crée une fiche projet liée à un dossier existant seulement', async () => {
    const { reg } = mk();
    const ok = (await reg.invoke('proj:save', { name: 'AURA', description: '', path: dir, status: 'active' })) as { ok: boolean; data: Project };
    expect(ok.ok).toBe(true);
    const bad = (await reg.invoke('proj:save', { name: 'X', description: '', path: join(dir, 'absent'), status: 'active' })) as { ok: boolean };
    expect(bad.ok).toBe(false);
  });
  it('supprimer un projet ne touche pas à son dossier', async () => {
    const { reg } = mk();
    const p = ((await reg.invoke('proj:save', { name: 'AURA', description: '', path: dir, status: 'active' })) as { data: Project }).data;
    await reg.invoke('proj:delete', { id: p.id });
    expect(((await reg.invoke('file:list', { path: dir })) as { data: DirListing }).data.entries.length).toBeGreaterThan(0);
  });
  it('demande confirmation avant d’ouvrir un exécutable, pas un document', async () => {
    const { reg, deps, confirm } = mk(false);
    await reg.invoke('file:open', { path: join(dir, 'a.txt') });
    expect(deps.openPath).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
    const r = (await reg.invoke('file:open', { path: join(dir, 'x.exe') })) as { ok: boolean; data: boolean };
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(r.data).toBe(false);
    expect(deps.openPath).toHaveBeenCalledTimes(1);
  });
  it('corbeille : confirmation requise, refus sur chemin protégé, rien si refus', async () => {
    const refuse = mk(false);
    const r1 = (await refuse.reg.invoke('file:trash', { path: join(dir, 'a.txt') })) as { data: boolean };
    expect(r1.data).toBe(false);
    expect(refuse.deps.trash).not.toHaveBeenCalled();
    const okay = mk(true);
    await okay.reg.invoke('file:trash', { path: join(dir, 'a.txt') });
    expect(okay.deps.trash).toHaveBeenCalledWith(join(dir, 'a.txt'));
    const prot = (await okay.reg.invoke('file:trash', { path: '/etc' })) as { ok: boolean };
    expect(prot.ok).toBe(false);
    expect(okay.deps.trash).toHaveBeenCalledTimes(1);
  });
  it('expose la recherche via IPC', async () => {
    const r = (await mk().reg.invoke('file:search', { path: dir, query: 'gros' })) as { data: FileScan };
    expect(r.data.files).toHaveLength(1);
  });
});

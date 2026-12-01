import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Logger } from '../src/main/core/logger';
import { Registry } from '../src/main/core/registry';
import { defaultCategories, registerMaintenanceModule } from '../src/main/modules/maintenance';

describe('maintenance', () => {
  let dir: string, tmp: string, perso: string, reg: Registry;
  let answer = true;
  const call = async (ch: string, p?: unknown) => (await reg.invoke(ch, p)) as { ok: boolean; data: any; error?: string };
  const old = (p: string, size = 1000) => { writeFileSync(p, Buffer.alloc(size)); const t = new Date(Date.now() - 3 * 86400_000); utimesSync(p, t, t); };

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'aura-maint-'));
    tmp = join(dir, 'Temp'); perso = join(dir, 'Documents');
    mkdirSync(join(tmp, 'sub'), { recursive: true }); mkdirSync(perso);
    old(join(tmp, 'a.tmp')); old(join(tmp, 'sub', 'b.tmp'), 2000);
    writeFileSync(join(tmp, 'recent.tmp'), 'x'); 
    writeFileSync(join(perso, 'cv.docx'), 'perso'); old(join(perso, 'cv.docx'));
    try { symlinkSync(perso, join(tmp, 'lien')); } catch {  }
    reg = new Registry({ logger: new Logger(join(dir, 'logs')), paths: { data: dir }, emit: () => undefined, confirm: async () => answer });
    registerMaintenanceModule(reg, { categories: () => [{ id: 'user-temp', label: 'Temp', note: '', root: tmp }, { id: 'absent', label: 'Absent', note: '', root: join(dir, 'nope') }] });
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('mesure sans rien supprimer, et signale un dossier absent', async () => {
    const r = (await call('maint:scan')).data;
    expect(r[0]).toMatchObject({ files: 2, bytes: 3000 });
    expect(r[1].error).toBeTruthy();
    expect(existsSync(join(tmp, 'a.tmp'))).toBe(true);
  });
  it('ne supprime rien si l’utilisateur refuse', async () => {
    answer = false;
    expect((await call('maint:clean', { ids: ['user-temp'] })).data).toBeNull();
    expect(existsSync(join(tmp, 'a.tmp'))).toBe(true);
    answer = true;
  });
  it('supprime les vieux temporaires, garde les récents, ne suit pas les liens, ne touche pas aux documents', async () => {
    const r = (await call('maint:clean', { ids: ['user-temp'] })).data;
    expect(r).toEqual({ deleted: 2, freedBytes: 3000, failed: 0 });
    expect(existsSync(join(tmp, 'a.tmp'))).toBe(false);
    expect(existsSync(join(tmp, 'recent.tmp'))).toBe(true);
    expect(existsSync(join(perso, 'cv.docx'))).toBe(true);
  });
  it('refuse des identifiants inconnus ou des chemins libres', async () => {
    expect((await call('maint:clean', { ids: ['../../x'] })).ok).toBe(false);
    expect((await call('maint:clean', { ids: [] })).ok).toBe(false);
    expect((await call('maint:clean', { ids: ['user-temp'], root: '/' })).ok).toBe(true); 
  });
  it('catégories par défaut limitées à des dossiers temporaires', () => {
    const c = defaultCategories({ TEMP: 'C:\\Users\\m\\AppData\\Local\\Temp', SystemRoot: 'C:\\Windows', LOCALAPPDATA: 'C:\\Users\\m\\AppData\\Local' });
    expect(c.map((x) => x.id)).toEqual(['user-temp', 'win-temp', 'crash-dumps', 'd3d-cache']);
  });
});

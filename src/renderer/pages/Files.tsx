import { useEffect, useState } from 'react';
import type { DirListing, FileEntry, FileScan } from '../../shared/types';
import { call } from '../api';
import { Card, ErrorNote, PageHead, when } from '../components/ui';

const size = (b: number) => (b >= 2 ** 30 ? `${(b / 2 ** 30).toFixed(2)} Go` : b >= 2 ** 20 ? `${(b / 2 ** 20).toFixed(1)} Mo` : b >= 1024 ? `${(b / 1024).toFixed(0)} Ko` : `${b} o`);

export const FILES_START_KEY = 'filesStart';
const ls = {
  get: (k: string) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  del: (k: string) => {
    try {
      localStorage.removeItem(k);
    } catch {
      /* ignoré */
    }
  },
};

export function Files() {
  const [places, setPlaces] = useState<{ name: string; path: string }[]>([]);
  const [dir, setDir] = useState<DirListing | null>(null);
  const [scan, setScan] = useState<{ title: string; res: FileScan } | null>(null);
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const guard = async (fn: () => Promise<void>) => {
    setErr(null);
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const go = (path: string) =>
    guard(async () => {
      const l = await call<DirListing>('file:list', { path });
      setDir(l);
      setTyped(l.path);
      setScan(null);
    });
  const reload = () => (dir ? go(dir.path) : Promise.resolve());

  useEffect(() => {
    void call<{ name: string; path: string }[]>('file:places').then((p) => {
      setPlaces(p);
      const start = ls.get(FILES_START_KEY);
      ls.del(FILES_START_KEY);
      const first = start ?? p.find((x) => x.name === 'Documents')?.path ?? p[0]?.path;
      if (first) void go(first);
    }).catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pickFolder = async () => {
    const p = await call<string | null>('sec:pickPath', { kind: 'folder' });
    if (p) await go(p);
  };
  const trash = (e: FileEntry) =>
    guard(async () => {
      const done = await call<boolean>('file:trash', { path: e.path });
      if (done) {
        setScan((s) => (s ? { ...s, res: { ...s.res, files: s.res.files.filter((f) => f.path !== e.path) } } : s));
        if (!scan) await reload();
      }
    });

  const rows: FileEntry[] = scan ? scan.res.files : (dir?.entries ?? []);

  return (
    <>
      <PageHead title="Fichiers" sub="Explore ton PC : ouvrir, afficher dans l’Explorateur, chercher, trouver les plus gros fichiers. La suppression passe par la corbeille Windows, après confirmation." />
      <div className="row" style={{ marginBottom: 10 }}>
        {places.map((p) => <button key={p.path} className="btn ghost" onClick={() => void go(p.path)}>{p.name}</button>)}
        <button className="btn ghost" onClick={() => void pickFolder().catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)))}>Autre dossier…</button>
      </div>
      <form className="row" style={{ marginBottom: 10 }} onSubmit={(e) => { e.preventDefault(); if (typed.trim()) void go(typed.trim()); }}>
        <button type="button" className="btn ghost" disabled={!dir?.parent} onClick={() => dir?.parent && void go(dir.parent)}>↑ Dossier parent</button>
        <input value={typed} onChange={(e) => setTyped(e.target.value)} style={{ flex: 1, minWidth: 300 }} aria-label="Chemin" />
        <button className="btn" type="submit">Aller</button>
      </form>
      <form className="row" style={{ marginBottom: 14 }} onSubmit={(e) => { e.preventDefault(); if (dir) void guard(async () => setScan({ title: `Résultats pour « ${q} » dans ${dir.path}`, res: await call<FileScan>('file:search', { path: dir.path, query: q }) })); }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Chercher un nom de fichier dans ce dossier et ses sous-dossiers…" style={{ width: 420 }} aria-label="Recherche" />
        <button className="btn" type="submit" disabled={busy || q.trim().length < 2 || !dir}>Chercher</button>
        <button type="button" className="btn ghost" disabled={busy || !dir} onClick={() => dir && void guard(async () => setScan({ title: `Plus gros fichiers de ${dir.path}`, res: await call<FileScan>('file:largest', { path: dir.path }) }))}>Plus gros fichiers</button>
        {scan && <button type="button" className="btn ghost" onClick={() => setScan(null)}>Retour au dossier</button>}
        {busy && <span className="label">Analyse en cours…</span>}
      </form>
      <ErrorNote error={err} />
      <Card title={scan ? scan.title : (dir?.path ?? '…')}>
        {scan && <p className="label">{scan.res.files.length} fichier(s) · {scan.res.visited.toLocaleString('fr-FR')} éléments parcourus en {(scan.res.ms / 1000).toFixed(1)} s{scan.res.truncated ? ' · parcours limité (profondeur, nombre ou durée) : résultats partiels' : ''}</p>}
        {!scan && dir?.truncated && <p className="label">Dossier très volumineux : seuls les 5 000 premiers éléments sont affichés.</p>}
        {rows.length === 0 && <span className="label">Aucun élément.</span>}
        <div className="stack">
          {rows.map((e) => (
            <div key={e.path} className="spread" style={{ borderTop: '1px solid var(--line)', paddingTop: 6 }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                {e.dir ? <button className="linklike" onClick={() => void go(e.path)}>📁 {e.name}</button> : <span>📄 {e.name}</span>}
                {scan && <div className="label trunc" title={e.path}>{e.path}</div>}
              </div>
              <span className="label" style={{ width: 90, textAlign: 'right' }}>{e.dir ? '' : size(e.size)}</span>
              <span className="label" style={{ width: 150 }}>{when(e.mtime)}</span>
              <div className="row" style={{ flexWrap: 'nowrap' }}>
                {!e.dir && <button className="btn ghost" onClick={() => void guard(async () => void (await call('file:open', { path: e.path })))}>Ouvrir</button>}
                <button className="btn ghost" onClick={() => void guard(async () => void (await call('file:reveal', { path: e.path })))}>Afficher</button>
                <button className="btn ghost" onClick={() => void trash(e)}>Corbeille</button>
              </div>
            </div>
          ))}
        </div>
      </Card>
    </>
  );
}

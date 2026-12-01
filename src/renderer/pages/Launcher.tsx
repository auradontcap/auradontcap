import { useEffect, useMemo, useState } from 'react';
import type { Game, GameScanReport, GameSource } from '../../shared/types';
import { call } from '../api';
import { Badge, Card, ErrorNote, PageHead, gb, when } from '../components/ui';
import { useCall } from '../hooks';

interface Data {
  games: Game[];
  report: GameScanReport | null;
  extraSteamRoots: string[];
}
const SRC: Record<GameSource, string> = { steam: 'Steam', epic: 'Epic', manual: 'Manuel' };

function useGames() {
  const d = useCall<Data>('game:list');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>) => {
    setErr(null);
    setBusy(true);
    try {
      await fn();
      d.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return { d, err: err ?? d.error, busy, run };
}

const dur = (ms: number) => { const m = Math.round(ms / 60000); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`; };

export function Launcher() {
  const { d, err, busy, run } = useGames();
  const [q, setQ] = useState('');
  const [src, setSrc] = useState<'' | GameSource | 'fav'>('');
  const [adding, setAdding] = useState<{ name: string; exe: string; args: string } | null>(null);
  const [steamDir, setSteamDir] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  const rows = useMemo(() => {
    const n = q.trim().toLowerCase();
    return (d.data?.games ?? []).filter((g) => !g.hidden && (!n || g.name.toLowerCase().includes(n)) && (!src || (src === 'fav' ? g.favorite : g.source === src)));
  }, [d.data, q, src]);

  // Première ouverture : analyse automatique (lecture seule) tant que rien n'a jamais été analysé.
  useEffect(() => {
    if (d.data && d.data.report === null) void run(() => call('game:scan', {}));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d.data === null]);

  const pick = async () => {
    const p = await call<string | null>('sec:pickPath', { kind: 'file' });
    if (p) setAdding({ name: p.split(/[\\/]/).pop()!.replace(/\.(exe|lnk)$/i, ''), exe: p, args: '' });
  };

  return (
    <>
      <PageHead title="Lanceur" sub="Tes jeux Steam et Epic détectés sur ce PC, plus ceux que tu ajoutes à la main. Lancement direct, favoris, aucune donnée envoyée." />
      <div className="row" style={{ marginBottom: 14 }}>
        <input placeholder="Rechercher un jeu…" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 260 }} aria-label="Rechercher" />
        <select value={src} onChange={(e) => setSrc(e.target.value as typeof src)} aria-label="Filtre">
          <option value="">Tous</option><option value="fav">Favoris</option><option value="steam">Steam</option><option value="epic">Epic</option><option value="manual">Ajoutés à la main</option>
        </select>
        <button className="btn" disabled={busy} onClick={() => void run(async () => { const r = await call<{ report: GameScanReport }>('game:scan', {}); setNotice(`${r.report.found.steam} jeu(x) Steam, ${r.report.found.epic} Epic.`); })}>{busy ? 'Analyse…' : 'Analyser les bibliothèques'}</button>
        <button className="btn ghost" onClick={() => void pick().catch((e: unknown) => void run(() => Promise.reject(e)))}>Ajouter un jeu (.exe)</button>
        <span className="label">{rows.length} jeu(x)</span>
      </div>
      <ErrorNote error={err} />
      {notice && <p className="label">{notice}</p>}
      {adding && (
        <Card title="Ajouter un jeu">
          <div className="stack">
            <input value={adding.name} onChange={(e) => setAdding({ ...adding, name: e.target.value })} placeholder="Nom" maxLength={120} aria-label="Nom" />
            <div className="label" style={{ wordBreak: 'break-all' }}>{adding.exe}</div>
            <input value={adding.args} onChange={(e) => setAdding({ ...adding, args: e.target.value })} placeholder="Arguments de lancement (facultatif)" maxLength={500} aria-label="Arguments" />
            <div className="row">
              <button className="btn" disabled={!adding.name.trim()} onClick={() => void run(async () => { await call('game:save', adding); setAdding(null); })}>Ajouter</button>
              <button className="btn ghost" onClick={() => setAdding(null)}>Annuler</button>
            </div>
          </div>
        </Card>
      )}
      {d.data?.report && d.data.report.notes.length > 0 && <div className="note">{d.data.report.notes.map((n) => <div key={n}>{n}</div>)}</div>}
      {d.data && d.data.games.length === 0 && (
        <Card title="Aucun jeu trouvé">
          <div className="stack">
            <span className="label">Si Steam est installé ailleurs, indique son dossier (celui qui contient « steamapps ») :</span>
            <div className="row">
              <input value={steamDir} onChange={(e) => setSteamDir(e.target.value)} placeholder="D:\Steam" style={{ width: 300 }} aria-label="Dossier Steam" />
              <button className="btn" disabled={!steamDir.trim() || busy} onClick={() => void run(() => call('game:scan', { extraSteamRoots: [...(d.data?.extraSteamRoots ?? []), steamDir.trim()] }))}>Chercher ici</button>
            </div>
          </div>
        </Card>
      )}
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', marginTop: 14 }}>
        {rows.map((g) => (
          <Card key={g.id}>
            <div className="spread">
              <b className="trunc" title={g.name} style={{ minWidth: 0 }}>{g.name}</b>
              <button className="btn ghost" aria-label={g.favorite ? 'Retirer des favoris' : 'Ajouter aux favoris'} onClick={() => void run(() => call('game:flag', { id: g.id, favorite: !g.favorite }))}>{g.favorite ? '★' : '☆'}</button>
            </div>
            <div className="row" style={{ margin: '6px 0' }}>
              <Badge kind="unknown">{SRC[g.source]}</Badge>
              {g.sizeBytes && <span className="label">{gb(g.sizeBytes)} Go</span>}
            </div>
            <div className="label">{g.playMs > 0 ? `Temps de jeu mesuré : ${dur(g.playMs)} (${g.sessions} session${g.sessions > 1 ? 's' : ''})` : 'Temps de jeu : aucun mesuré (compté seulement quand AURADONTCAP est ouvert)'}</div>
            <div className="label">{g.lastPlayed ? `Lancé d’ici le ${when(g.lastPlayed)} (${g.launches}×)` : 'Jamais lancé depuis AURADONTCAP'}</div>
            <div className="row" style={{ marginTop: 10 }}>
              <button className="btn" onClick={() => void run(() => call('game:launch', { id: g.id }))}>Jouer</button>
              <button className="btn ghost" onClick={() => { const m = g.source === 'manual' ? `Retirer « ${g.name} » du lanceur ? Le jeu lui-même n’est pas touché.` : `Masquer « ${g.name} » ? Le jeu reste installé ; tu le retrouves dans Bibliothèque.`; if (window.confirm(m)) void run(() => call('game:remove', { id: g.id })); }}>{g.source === 'manual' ? 'Retirer' : 'Masquer'}</button>
            </div>
          </Card>
        ))}
      </div>
    </>
  );
}

export function Library() {
  const { d, err, run } = useGames();
  const games = d.data?.games ?? [];
  const hidden = games.filter((g) => g.hidden);
  const recent = games.filter((g) => g.lastPlayed).sort((a, b) => b.lastPlayed! - a.lastPlayed!).slice(0, 8);
  const total = games.reduce((n, g) => n + (g.sizeBytes ?? 0), 0);
  const by = (s: GameSource) => games.filter((g) => g.source === s && !g.hidden).length;
  return (
    <>
      <PageHead title="Bibliothèque" sub="Vue d’ensemble de ta collection et des jeux masqués." />
      <ErrorNote error={err} />
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
        <Card title="Steam"><b style={{ fontSize: 26 }}>{by('steam')}</b></Card>
        <Card title="Epic"><b style={{ fontSize: 26 }}>{by('epic')}</b></Card>
        <Card title="Ajoutés à la main"><b style={{ fontSize: 26 }}>{by('manual')}</b></Card>
        <Card title="Taille connue"><b style={{ fontSize: 26 }}>{gb(total)} Go</b><div className="label">Steam uniquement (Epic ne la fournit pas)</div></Card>
      </div>
      <div style={{ marginTop: 16 }}>
        <Card title="Lancés récemment depuis AURADONTCAP">
          {recent.length === 0 && <span className="label">Aucun lancement pour l’instant.</span>}
          <div className="stack">{recent.map((g) => <div key={g.id} className="spread"><span>{g.name}</span><span className="label">{when(g.lastPlayed)} · {g.launches}×</span></div>)}</div>
        </Card>
      </div>
      <div style={{ marginTop: 16 }}>
        <Card title={`Jeux masqués (${hidden.length})`}>
          {hidden.length === 0 && <span className="label">Aucun.</span>}
          <div className="stack">{hidden.map((g) => <div key={g.id} className="spread"><span>{g.name} <Badge kind="unknown">{SRC[g.source]}</Badge></span><button className="btn ghost" onClick={() => void run(() => call('game:flag', { id: g.id, hidden: false }))}>Réafficher</button></div>)}</div>
        </Card>
      </div>
    </>
  );
}

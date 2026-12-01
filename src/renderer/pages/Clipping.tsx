import { useEffect, useState } from 'react';
import type { ClipEncoder, ClipEvent, ClipJob, ClipStatus, EncoderState, ProbeInfo } from '../../shared/types';
import { call, on } from '../api';
import { Badge, Card, ErrorNote, PageHead, when } from '../components/ui';
import { useCall } from '../hooks';

const ENC_LABEL: Record<Exclude<ClipEncoder, 'copy'>, string> = { libx264: 'x264 (processeur)', h264_nvenc: 'H.264 NVENC (NVIDIA)', hevc_nvenc: 'HEVC NVENC (NVIDIA)' };
const STATE_KIND: Record<EncoderState, string> = { ok: 'ok', absent: 'unknown', broken: 'critical' };
const STATE_TXT: Record<EncoderState, string> = { ok: 'fonctionne', absent: 'absent de ce FFmpeg', broken: 'ne fonctionne pas sur ce PC' };
const fmt = (s: number | null) => (s === null ? '—' : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`);
const mmss = (ms: number) => `${String(Math.floor(ms / 60000)).padStart(2, '0')}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;

const CLIP_CHOICES = [10, 15, 20, 30, 45, 60, 90, 120, 180, 300, 600];

export function Clipping() {
  const st = useCall<ClipStatus>('clip:status');
  const [err, setErr] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [ffPath, setFfPath] = useState('');
  const [busy, setBusy] = useState(false);

  // cut
  const [file, setFile] = useState<string | null>(null);
  const [info, setInfo] = useState<ProbeInfo | null>(null);
  const [start, setStart] = useState('0');
  const [end, setEnd] = useState('');
  const [enc, setEnc] = useState<ClipEncoder>('copy');
  const [quality, setQuality] = useState(21);
  const [maxH, setMaxH] = useState('');
  const [audio, setAudio] = useState(true);
  const [name, setName] = useState('');
  // capture
  const ls = (k: string, d: string) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
  const lsSet = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* indisponible */ } };
  const [fps, setFpsState] = useState(Number(ls('clipFps', '60')));
  const setFps = (n: number) => { setFpsState(n); lsSet('clipFps', String(n)); };
  const [cEnc, setCEnc] = useState<Exclude<ClipEncoder, 'copy'>>('libx264');
  const [encTouched, setEncTouched] = useState(false);
  const [gpuCap, setGpuCap] = useState(true);
  const [cQ, setCQ] = useState(23);
  const [dev, setDev] = useState('');
  const [devices, setDevices] = useState<string[]>([]);
  const [bufferSec, setBufferSec] = useState(30);
  const [saveSec, setSaveSec] = useState(Number(ls('clipSec', '30')));
  const setClipSec = (n: number) => { setSaveSec(n); lsSet('clipSec', String(n)); };

  useEffect(() => on<ClipEvent>('clip:event', () => st.reload()), [st]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (st.data?.ffmpeg && st.data.platform === 'win32') void call<{ audio: string[] }>('clip:devices').then((d) => setDevices(d.audio)).catch(() => undefined);
  }, [st.data?.ffmpeg?.path, st.data?.platform]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (fn: () => Promise<unknown>) => {
    setErr(null);
    setBusy(true);
    try {
      await fn();
      st.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const ff = st.data?.ffmpeg ?? null;
  const usable = (e: ClipEncoder) => e === 'copy' || ff?.encoders[e] === 'ok';
  // Par défaut : la carte graphique (NVENC) dès qu'elle fonctionne vraiment, sinon le processeur (x264).
  useEffect(() => {
    if (!ff || encTouched) return;
    setCEnc(ff.encoders.h264_nvenc === 'ok' ? 'h264_nvenc' : 'libx264');
  }, [ff, encTouched]);
  const gpuOn = !!ff && cEnc !== 'libx264' && ff.gpuCapture === 'ok' && gpuCap;
  const modeText = !ff ? '' : cEnc === 'libx264'
    ? 'Encodage par le PROCESSEUR (x264) : peut ralentir un jeu. Choisis NVENC si ta carte NVIDIA le permet.'
    : gpuOn ? 'Capture ET encodage par la carte graphique (ddagrab + NVENC) : impact minimal sur le processeur.'
    : 'Encodage par la carte graphique (NVENC) ; la capture d’écran GDI utilise un peu le processeur' + (ff.gpuCapture === 'absent' ? ' (capture GPU indisponible avec ce FFmpeg : prends une version récente « full/gyan »).' : ff.gpuCapture === 'broken' ? ' (la capture GPU a échoué au test).' : '.');
  const pick = () => act(async () => {
    const p = await call<string | null>('sec:pickPath', { kind: 'file' });
    if (!p) return;
    setFile(p);
    setInfo(null);
    const i = await call<ProbeInfo>('clip:probe', { path: p });
    setInfo(i);
    setStart('0');
    setEnd(i.durationSec ? String(Math.floor(i.durationSec)) : '');
  });
  const pickDir = () => act(async () => {
    const p = await call<string | null>('sec:pickPath', { kind: 'folder' });
    if (p) await call('clip:setup', { outputDir: p });
  });

  const recJob = st.data?.recording;
  const live = recJob || st.data?.replay;
  const running = st.data?.jobs.filter((j) => j.status === 'running' && j.kind !== 'record') ?? [];

  return (
    <>
      <PageHead title="Clipping et capture" sub="Coupe de vidéos, enregistrement d’écran et tampon de rediffusion (replay) avec FFmpeg. Tout reste sur ce PC." />
      <ErrorNote error={err ?? st.error} />

      <Card title="FFmpeg" right={<button className="btn ghost" disabled={busy} onClick={() => void act(() => call('clip:detect'))}>{busy ? '…' : 'Détecter à nouveau'}</button>}>
        {!st.data && <span className="label">Détection en cours…</span>}
        {st.data && !ff && (
          <div className="stack">
            <p>FFmpeg n’a pas été trouvé sur ce PC. Installe-le en ouvrant un terminal et en tapant <code>winget install Gyan.FFmpeg</code>, puis clique sur « Détecter à nouveau » (ou redémarre AURADONTCAP). Tu peux aussi indiquer son emplacement :</p>
            <div className="row">
              <input value={ffPath} onChange={(e) => setFfPath(e.target.value)} placeholder="C:\ffmpeg\bin\ffmpeg.exe" style={{ width: 380 }} aria-label="Chemin de ffmpeg.exe" />
              <button className="btn" disabled={!ffPath.trim() || busy} onClick={() => void act(() => call('clip:setup', { ffmpegPath: ffPath.trim() }))}>Utiliser</button>
            </div>
          </div>
        )}
        {ff && (
          <div className="stack">
            <div className="label">Version {ff.version} · {ff.path} · {ff.probe ? 'ffprobe disponible' : 'ffprobe introuvable (analyse des fichiers impossible)'}</div>
            <div className="row">
              {(Object.keys(ENC_LABEL) as Exclude<ClipEncoder, 'copy'>[]).map((e) => <Badge key={e} kind={STATE_KIND[ff.encoders[e]]}>{ENC_LABEL[e]} : {STATE_TXT[ff.encoders[e]]}</Badge>)}
              <Badge kind={STATE_KIND[ff.gpuCapture]}>Capture par la carte graphique (ddagrab) : {st.data?.platform === 'win32' ? STATE_TXT[ff.gpuCapture] : 'Windows requis'}</Badge>
            </div>
            <div className="row">
              <span className="label">Dossier de sortie : {st.data?.outputDir}</span>
              <button className="btn ghost" onClick={() => void pickDir()}>Changer…</button>
              <button className="btn ghost" onClick={() => void act(() => call('file:open', { path: st.data!.outputDir }))}>Ouvrir</button>
            </div>
          </div>
        )}
      </Card>

      {ff && (
        <>
          <div style={{ marginTop: 16 }}>
            <Card title="Couper une vidéo">
              <div className="stack">
                <div className="row">
                  <button className="btn" disabled={busy} onClick={() => void pick()}>Choisir une vidéo…</button>
                  <span className="label" style={{ wordBreak: 'break-all' }}>{file ?? 'Aucun fichier'}</span>
                </div>
                {info && <div className="label">{info.width}×{info.height} · {info.fps ?? '?'} i/s · {info.videoCodec} / {info.audioCodec ?? 'sans audio'} · durée {fmt(info.durationSec)}</div>}
                {file && (
                  <>
                    <div className="row">
                      <label className="lbl">Début <input value={start} onChange={(e) => setStart(e.target.value)} style={{ width: 110 }} placeholder="0 ou 1:30" /></label>
                      <label className="lbl">Fin <input value={end} onChange={(e) => setEnd(e.target.value)} style={{ width: 110 }} placeholder="90 ou 1:30" /></label>
                      <span className="label">formats : 90 · 1:30 · 01:02:03.5</span>
                    </div>
                    <div className="row">
                      <label className="lbl">Mode
                        <select value={enc} onChange={(e) => setEnc(e.target.value as ClipEncoder)} aria-label="Mode">
                          <option value="copy">Copie sans perte (instantané, coupe sur image clé)</option>
                          {(Object.keys(ENC_LABEL) as Exclude<ClipEncoder, 'copy'>[]).map((e) => <option key={e} value={e} disabled={!usable(e)}>{ENC_LABEL[e]}{usable(e) ? '' : ' — indisponible'}</option>)}
                        </select>
                      </label>
                      {enc !== 'copy' && (
                        <>
                          <label className="lbl">Qualité {quality} <input type="range" min={14} max={35} value={quality} onChange={(e) => setQuality(Number(e.target.value))} /></label>
                          <label className="lbl">Hauteur max
                            <select value={maxH} onChange={(e) => setMaxH(e.target.value)} aria-label="Hauteur max"><option value="">Origine</option><option value="1080">1080p</option><option value="720">720p</option><option value="480">480p</option></select>
                          </label>
                        </>
                      )}
                      <label className="chk"><input type="checkbox" checked={audio} onChange={(e) => setAudio(e.target.checked)} />Garder le son</label>
                    </div>
                    <div className="row">
                      <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Nom du clip (facultatif)" style={{ width: 260 }} maxLength={120} aria-label="Nom" />
                      <button className="btn" disabled={busy || running.some((j) => j.kind === 'cut') || !end.trim()} onClick={() => void act(() => call('clip:cut', { input: file, start, end, encoder: enc, quality, maxHeight: maxH ? Number(maxH) : null, audio, name: name || undefined }))}>Couper</button>
                    </div>
                  </>
                )}
              </div>
            </Card>
          </div>

          <div style={{ marginTop: 16 }}>
            <Card title="Capture d’écran">
              <div className="stack">
                <div className="row">
                  <label className="lbl">Images/s <select value={fps} onChange={(e) => setFps(Number(e.target.value))} disabled={!!live} aria-label="Images par seconde">{[30, 60, 120].map((n) => <option key={n}>{n}</option>)}</select></label>
                  <label className="lbl">Encodeur
                    <select value={cEnc} onChange={(e) => { setEncTouched(true); setCEnc(e.target.value as typeof cEnc); }} disabled={!!live} aria-label="Encodeur de capture">
                      {(Object.keys(ENC_LABEL) as Exclude<ClipEncoder, 'copy'>[]).map((e) => <option key={e} value={e} disabled={!usable(e)}>{ENC_LABEL[e]}{usable(e) ? '' : ' — indisponible'}</option>)}
                    </select>
                  </label>
                  <label className="lbl">Qualité {cQ} <input type="range" min={14} max={35} value={cQ} disabled={!!live} onChange={(e) => setCQ(Number(e.target.value))} /></label>
                  {st.data?.platform === 'win32' && (
                    <label className="lbl">Audio
                      <select value={dev} onChange={(e) => setDev(e.target.value)} disabled={!!live} aria-label="Périphérique audio"><option value="">Aucun</option>{devices.map((d) => <option key={d}>{d}</option>)}</select>
                    </label>
                  )}
                </div>
                <div className="label" role="status">{modeText}{fps >= 120 && !gpuOn ? ' 120 i/s : la capture GDI ne tient pas ce rythme, prends plutôt 60 i/s (ou la capture GPU).' : ''}</div>
                {ff && cEnc !== 'libx264' && ff.gpuCapture === 'ok' && <label className="chk"><input type="checkbox" checked={gpuCap} disabled={!!live} onChange={(e) => setGpuCap(e.target.checked)} />Capture par la carte graphique (recommandé)</label>}
                <div className="row">
                  {recJob ? (
                    <>
                      <Badge kind="critical">● REC {mmss(now - recJob.startedAt)}</Badge>
                      <button className="btn danger" disabled={busy} onClick={() => void act(() => call('clip:rec:stop'))}>Arrêter et enregistrer</button>
                    </>
                  ) : (
                    <button className="btn" disabled={busy || !!live} onClick={() => void act(() => call('clip:rec:start', { fps, encoder: cEnc, quality: cQ, audioDevice: dev || null, gpuCapture: gpuCap }))}>Démarrer l’enregistrement</button>
                  )}
                </div>
                <hr style={{ border: 0, borderTop: '1px solid var(--line)', width: '100%' }} />
                <div className="label">Tampon de rediffusion : garde en continu les dernières secondes ; tu sauvegardes après un beau moment. Il utilise le processeur ou la carte graphique et un peu de disque tant qu’il est actif.</div>
                <div className="row">
                  {st.data?.replay ? (
                    <>
                      <Badge kind="critical">● Tampon actif ({st.data.replay.bufferSec} s · {st.data.replay.gpu ? 'GPU' : 'GDI'}) · {mmss(now - st.data.replay.startedAt)}</Badge>
                      <label className="lbl">Clipper les
                        <select value={Math.min(saveSec, st.data.replay.bufferSec)} onChange={(e) => { const n = Number(e.target.value); setClipSec(n); void act(() => call('clip:replay:config', { clipSec: n })); }} aria-label="Durée du clip en arrière">
                          {CLIP_CHOICES.filter((n) => n <= st.data!.replay!.bufferSec).map((n) => <option key={n} value={n}>{n} s</option>)}
                        </select> dernières secondes
                      </label>
                      <button className="btn" disabled={busy} onClick={() => void act(() => call('clip:replay:save', { seconds: Math.min(saveSec, st.data!.replay!.bufferSec) }))}>Clipper maintenant</button>
                      <button className="btn ghost" disabled={busy} onClick={() => void act(() => call('clip:replay:stop'))}>Arrêter le tampon</button>
                      <span className="label">{st.data.replay.hotkeyOk ? `Raccourci global (même en jeu) : ${st.data.replay.hotkey.replace('CommandOrControl', 'Ctrl')} → clip des ${st.data.replay.clipSec} dernières secondes` : 'Raccourci global indisponible (déjà utilisé par une autre application) : utilise le bouton.'}</span>
                    </>
                  ) : (
                    <>
                      <label className="lbl">Durée gardée en mémoire <select value={bufferSec} onChange={(e) => setBufferSec(Number(e.target.value))} disabled={!!live} aria-label="Durée du tampon">{[30, 60, 120, 300, 600].map((n) => <option key={n} value={n}>{n} s</option>)}</select></label>
                      <label className="lbl">Clip = les <select value={Math.min(saveSec, bufferSec)} onChange={(e) => setClipSec(Number(e.target.value))} disabled={!!live} aria-label="Durée du clip en arrière">{CLIP_CHOICES.filter((n) => n <= bufferSec).map((n) => <option key={n} value={n}>{n} s</option>)}</select> dernières secondes</label>
                      <button className="btn" disabled={busy || !!live} onClick={() => void act(() => call('clip:replay:start', { fps, encoder: cEnc, quality: cQ, audioDevice: dev || null, bufferSec, clipSec: Math.min(saveSec, bufferSec), gpuCapture: gpuCap }))}>Activer le tampon</button>
                    </>
                  )}
                </div>
                <p className="label">Un jeu en plein écran exclusif peut apparaître noir (GDI) ; le mode « plein écran fenêtré » est le plus fiable. L’enregistrement tourne en priorité basse pour laisser la main au jeu : si le PC est saturé, il peut perdre quelques images plutôt que de ralentir le jeu.</p>
              </div>
            </Card>
          </div>
        </>
      )}

      <div style={{ marginTop: 16 }}>
        <Card title={`Historique (${st.data?.jobs.length ?? 0})`} right={<button className="btn ghost" disabled={!st.data?.jobs.length} onClick={() => void act(() => call('clip:history:clear'))}>Vider la liste</button>}>
          {st.data?.jobs.length === 0 && <span className="label">Aucune opération.</span>}
          <div className="stack">
            {st.data?.jobs.slice(0, 30).map((j: ClipJob) => (
              <div key={j.id} style={{ borderTop: '1px solid var(--line)', paddingTop: 8 }}>
                <div className="spread">
                  <div className="row">
                    <Badge kind={j.status === 'done' ? 'ok' : j.status === 'running' ? 'partial' : j.status === 'cancelled' ? 'unknown' : 'critical'}>{j.status === 'done' ? 'terminé' : j.status === 'running' ? 'en cours' : j.status === 'cancelled' ? 'annulé' : 'erreur'}</Badge>
                    <b>{j.kind === 'cut' ? 'Coupe' : j.kind === 'record' ? 'Enregistrement' : 'Replay'}</b>
                    <span className="label">{when(j.startedAt)}</span>
                  </div>
                  <div className="row">
                    {j.status === 'running' && j.kind === 'cut' && <button className="btn ghost" onClick={() => void act(() => call('clip:cancel', { jobId: j.id }))}>Annuler</button>}
                    {j.status === 'done' && <button className="btn ghost" onClick={() => void act(() => call('file:open', { path: j.output }))}>Lire</button>}
                    {j.status === 'done' && <button className="btn ghost" onClick={() => void act(() => call('file:reveal', { path: j.output }))}>Afficher</button>}
                  </div>
                </div>
                <div className="label" style={{ wordBreak: 'break-all' }}>{j.output}</div>
                {j.status === 'running' && j.pct !== null && <div className="bar" style={{ marginTop: 4 }}><i style={{ width: `${j.pct}%` }} /></div>}
                {j.error && <div className="err" role="alert">{j.error}</div>}
              </div>
            ))}
          </div>
        </Card>
      </div>
    </>
  );
}

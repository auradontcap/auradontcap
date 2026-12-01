import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { constants as osConst, setPriority } from 'node:os';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join } from 'node:path';
import { z } from 'zod';
import type { ClipEncoder, ClipEvent, ClipJob, ClipStatus, EncoderState, ProbeInfo } from '../../../shared/types';
import type { Registry } from '../../core/registry';
import { JsonStore } from '../../core/store';
import {
  SEGMENT_SEC, VIDEO_EXT, buildConcatArgs, gpuCaptureTestArgs, buildCutArgs, buildRecordArgs, buildRemuxArgs, buildReplayArgs, concatList, parseDshowDevices, parseEncoders,
  parseProbe, parseProgressSec, parseTime, parseVersion, stem, uniqueOutput,
} from './ffmpeg';

export interface ClippingDeps {
  defaultOutputDir: string;
  tempDir: string;
  notify: (title: string, body: string) => void;
  shortcut?: { register: (accelerator: string, cb: () => void) => boolean; unregister: (accelerator: string) => void };
  platform?: NodeJS.Platform;
  
  display?: string;
  
  candidates?: string[];
}

interface State {
  ffmpegPath: string | null;
  outputDir: string | null;
  jobs: ClipJob[];
}
type Info = NonNullable<ClipStatus['ffmpeg']>;

const REPLAY_HOTKEY = 'CommandOrControl+Alt+F10';

const run = (file: string, args: string[], timeout = 15_000): Promise<{ code: number; out: string; err: string }> =>
  new Promise((resolve) => {
    execFile(file, args, { timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (e, out, err) => {
      const code = e ? (typeof (e as { code?: unknown }).code === 'number' ? ((e as { code: number }).code) : 1) : 0;
      resolve({ code, out: String(out), err: String(err) });
    });
  });

const isFile = (p: string) => stat(p).then((s) => s.isFile(), () => false);
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);






export function registerClippingModule(reg: Registry, deps: ClippingDeps): void {
  const { logger, emit, paths } = reg.services;
  const platform = deps.platform ?? process.platform;
  const store = new JsonStore<State>(join(paths.data, 'clipping.json'), { ffmpegPath: null, outputDir: null, jobs: [] });
  const outDir = () => store.get().outputDir ?? deps.defaultOutputDir;

  let info: Info | null = null;
  let detected = false;
  const procs = new Map<string, ChildProcess>();
  let recording: { jobId: string; gpu: boolean } | null = null;
  let replay: { startedAt: number; bufferSec: number; clipSec: number; dir: string; proc: ChildProcess; hotkeyOk: boolean; fps: number; gpu: boolean } | null = null;

  const send = (e: ClipEvent) => emit('clip:event', e);
  const jobs = () => store.get().jobs;
  const patchJob = (id: string, p: Partial<ClipJob>) =>
    store.update((d) => {
      const j = d.jobs.find((x) => x.id === id);
      if (j) Object.assign(j, p);
    });
  const addJob = (j: ClipJob) =>
    store.update((d) => {
      d.jobs.push(j);
      if (d.jobs.length > 60) d.jobs.splice(0, d.jobs.length - 60);
    });
  
  store.update((d) => {
    for (const j of d.jobs) if (j.status === 'running') Object.assign(j, { status: 'error', error: 'Interrompu (l’application a été fermée).', endedAt: j.endedAt ?? Date.now() });
  });

  async function testEncoder(bin: string, name: string, compiled: boolean): Promise<EncoderState> {
    if (!compiled) return 'absent';
    const r = await run(bin, ['-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=256x256:d=0.2', '-frames:v', '1', '-c:v', name, '-f', 'null', '-'], 20_000);
    return r.code === 0 ? 'ok' : 'broken';
  }

  
  async function testGpuCapture(bin: string, nv: 'h264_nvenc' | 'hevc_nvenc' | null): Promise<EncoderState> {
    if (platform !== 'win32' || !nv) return 'absent';
    const f = await run(bin, ['-hide_banner', '-filters'], 10_000);
    if (!/\bddagrab\b/.test(f.out)) return 'absent';
    return (await run(bin, gpuCaptureTestArgs(nv), 20_000)).code === 0 ? 'ok' : 'broken';
  }
  
  const lowPriority = (child: ChildProcess): void => {
    try {
      if (child.pid) setPriority(child.pid, osConst.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      
    }
  };

  async function detect(): Promise<Info | null> {
    const stored = store.get().ffmpegPath;
    const defaults = platform === 'win32'
      ? ['C:\\ffmpeg\\bin\\ffmpeg.exe', 'C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe', join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe'), join(process.env.USERPROFILE ?? '', 'scoop', 'shims', 'ffmpeg.exe')]
      : [];
    const list = [...(stored ? [stored] : []), ...(deps.candidates ?? defaults), 'ffmpeg'];
    for (const bin of list) {
      const v = await run(bin, ['-version'], 8000);
      const version = v.code === 0 ? parseVersion(v.out) : null;
      if (!version) continue;
      const enc = parseEncoders((await run(bin, ['-hide_banner', '-encoders'])).out);
      const probeBin = isAbsolute(bin) ? join(dirname(bin), basename(bin).replace(/ffmpeg/i, 'ffprobe')) : 'ffprobe';
      const probe = (await run(probeBin, ['-version'], 8000)).code === 0;
      const [x264, h264, hevc] = await Promise.all([testEncoder(bin, 'libx264', enc.libx264), testEncoder(bin, 'h264_nvenc', enc.h264_nvenc), testEncoder(bin, 'hevc_nvenc', enc.hevc_nvenc)]);
      const gpuCapture = await testGpuCapture(bin, h264 === 'ok' ? 'h264_nvenc' : hevc === 'ok' ? 'hevc_nvenc' : null);
      info = { path: bin, version, probe, encoders: { libx264: x264, h264_nvenc: h264, hevc_nvenc: hevc }, gpuCapture };
      detected = true;
      logger.info('clipping', `FFmpeg ${version} (${bin}) — x264:${x264} h264_nvenc:${h264} hevc_nvenc:${hevc} capture GPU:${gpuCapture}`);
      return info;
    }
    info = null;
    detected = true;
    return null;
  }
  const need = async (): Promise<Info> => {
    if (!detected) await detect();
    if (!info) throw new Error('FFmpeg est introuvable. Installe-le (winget install Gyan.FFmpeg) ou indique son chemin dans la page Clipping.');
    return info;
  };
  const probeBin = (i: Info) => (isAbsolute(i.path) ? join(dirname(i.path), basename(i.path).replace(/ffmpeg/i, 'ffprobe')) : 'ffprobe');
  async function probe(i: Info, file: string): Promise<ProbeInfo> {
    if (!i.probe) throw new Error('ffprobe est introuvable à côté de ffmpeg : analyse du fichier impossible.');
    const r = await run(probeBin(i), ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], 30_000);
    if (r.code !== 0) throw new Error(`Fichier illisible : ${r.err.trim().split('\n').pop() ?? 'erreur ffprobe'}`);
    return parseProbe(r.out);
  }
  const usable = (i: Info, enc: ClipEncoder) => enc === 'copy' || i.encoders[enc] === 'ok';
  const checkEncoder = (i: Info, enc: ClipEncoder) => {
    if (!usable(i, enc)) throw new Error(enc === 'libx264' ? 'L’encodeur x264 est indisponible dans cette version de FFmpeg.' : `L’encodeur ${enc} ne fonctionne pas sur ce PC (carte NVIDIA/pilote requis). Choisis x264 ou une autre option.`);
  };

  /** Lance ffmpeg pour un travail ; suit la progression ; met à jour l'historique. */
  function launch(job: ClipJob, bin: string, args: string[], opt: { totalSec?: number | null; stdin?: boolean; keepOutput?: boolean; remuxFrom?: string; onExit?: () => void } = {}): void {
    const child = spawn(bin, args, { windowsHide: true, stdio: [opt.stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    procs.set(job.id, child);
    if (job.kind === 'record') lowPriority(child);
    let errTail = '';
    let cancelled = false;
    (child as ChildProcess & { markCancelled?: () => void }).markCancelled = () => void (cancelled = true);
    child.stderr?.on('data', (b: Buffer) => void (errTail = (errTail + b.toString()).slice(-2000)));
    let lastPct = -1;
    child.stdout?.on('data', (b: Buffer) => {
      const sec = parseProgressSec(b.toString());
      if (sec !== null && opt.totalSec) {
        const pct = Math.min(99, Math.round((sec / opt.totalSec) * 100));
        if (pct !== lastPct) {
          lastPct = pct;
          patchJob(job.id, { pct });
          send({ jobId: job.id, type: 'progress', pct });
        }
      }
    });
    child.on('error', (e) => {
      procs.delete(job.id);
      patchJob(job.id, { status: 'error', error: e.message, endedAt: Date.now() });
      send({ jobId: job.id, type: 'error', message: e.message });
      opt.onExit?.();
    });
    child.on('close', (code) => {
      procs.delete(job.id);
      const ok = code === 0 || (opt.stdin === true && code === 255) /* arrêt par « q » */;
      void (async () => {
        let remuxErr: string | null = null;
        if (ok && opt.remuxFrom) {
          // Enregistrement : le MPEG-TS devient un MP4 par simple copie (aucun ré-encodage).
          if (await isFile(opt.remuxFrom)) {
            const r = await run(bin, buildRemuxArgs(opt.remuxFrom, job.output), 600_000);
            if (r.code !== 0) remuxErr = `${r.err.trim().split('\n').slice(-2).join(' ') || 'Assemblage du MP4 impossible.'} (enregistrement brut conservé : ${opt.remuxFrom})`;
            else await rm(opt.remuxFrom, { force: true });
          } else remuxErr = 'Aucune image enregistrée.';
        }
        if (ok && !remuxErr && (await isFile(job.output))) {
          patchJob(job.id, { status: 'done', pct: 100, endedAt: Date.now() });
          send({ jobId: job.id, type: 'done' });
          logger.info('clipping', `Terminé : ${job.output}`);
        } else {
          if (!opt.keepOutput) await rm(job.output, { force: true });
          const msg = cancelled ? 'Annulé.' : remuxErr ?? (errTail.trim().split('\n').slice(-3).join(' ') || `FFmpeg s’est arrêté (code ${code}).`);
          patchJob(job.id, { status: cancelled ? 'cancelled' : 'error', error: cancelled ? null : msg, endedAt: Date.now() });
          send({ jobId: job.id, type: 'error', message: msg });
          if (!cancelled) logger.warn('clipping', `Échec : ${msg}`);
        }
        opt.onExit?.();
      })();
    });
  }

  const stopProc = (id: string, graceful: boolean): Promise<void> =>
    new Promise((resolve) => {
      const p = procs.get(id);
      if (!p) return resolve();
      p.once('close', () => resolve());
      if (graceful && p.stdin?.writable) {
        p.stdin.write('q\n');
        setTimeout(() => procs.has(id) && p.kill(), 10_000).unref?.();
      } else p.kill();
    });

  // ── handlers ──
  const statusNow = (): ClipStatus => {
    const rec = recording ? jobs().find((j) => j.id === recording!.jobId) : undefined;
    return {
      ffmpeg: info,
      outputDir: outDir(),
      jobs: [...jobs()].reverse(),
      recording: recording && rec ? { jobId: rec.id, startedAt: rec.startedAt, output: rec.output, gpu: recording.gpu } : null,
      replay: replay ? { startedAt: replay.startedAt, bufferSec: replay.bufferSec, clipSec: replay.clipSec, hotkey: REPLAY_HOTKEY, hotkeyOk: replay.hotkeyOk, gpu: replay.gpu } : null,
      platform,
    };
  };
  reg.handle('clip:status', null, async () => {
    if (!detected) await detect();
    return statusNow();
  });
  reg.handle('clip:detect', null, async () => {
    await detect();
    return statusNow();
  });

  reg.handle('clip:setup', z.object({ ffmpegPath: z.string().max(500).nullable().optional(), outputDir: z.string().max(500).nullable().optional() }), async (i) => {
    if (i.outputDir !== undefined) {
      if (i.outputDir !== null) {
        if (!isAbsolute(i.outputDir)) throw new Error('Le dossier de sortie doit être un chemin complet.');
        await mkdir(i.outputDir, { recursive: true });
      }
      store.update((d) => void (d.outputDir = i.outputDir ?? null));
    }
    if (i.ffmpegPath !== undefined) {
      if (i.ffmpegPath !== null) {
        if (!isAbsolute(i.ffmpegPath) || !/^ffmpeg(\.exe)?$/i.test(basename(i.ffmpegPath))) throw new Error('Indique le chemin complet de ffmpeg.exe.');
        if (!parseVersion((await run(i.ffmpegPath, ['-version'], 8000)).out)) throw new Error('Ce fichier ne répond pas comme FFmpeg.');
      }
      store.update((d) => void (d.ffmpegPath = i.ffmpegPath ?? null));
      await detect();
    }
    return statusNow();
  });

  reg.handle('clip:probe', z.object({ path: z.string().max(1024) }), async ({ path }) => {
    const i = await need();
    if (!isAbsolute(path) || !VIDEO_EXT.test(path) || !(await isFile(path))) throw new Error('Choisis un fichier vidéo existant.');
    return probe(i, path);
  });

  reg.handle(
    'clip:cut',
    z.object({
      input: z.string().max(1024), start: z.string().max(20), end: z.string().max(20),
      encoder: z.enum(['copy', 'libx264', 'h264_nvenc', 'hevc_nvenc']), quality: z.number().min(14).max(35),
      maxHeight: z.number().int().min(144).max(4320).nullable(), audio: z.boolean(), name: z.string().max(120).optional(),
    }),
    async (i) => {
      const f = await need();
      if (jobs().some((j) => j.kind === 'cut' && j.status === 'running')) throw new Error('Une coupe est déjà en cours.');
      if (!isAbsolute(i.input) || !VIDEO_EXT.test(i.input) || !(await isFile(i.input))) throw new Error('Choisis un fichier vidéo existant.');
      checkEncoder(f, i.encoder);
      const s = parseTime(i.start);
      const e = parseTime(i.end);
      if (s === null || e === null) throw new Error('Temps invalide : utilise 90, 1:30 ou 01:02:03.5.');
      if (e <= s) throw new Error('La fin doit être après le début.');
      let total = e - s;
      if (f.probe) {
        const p = await probe(f, i.input);
        if (p.durationSec !== null) {
          if (s >= p.durationSec) throw new Error(`Le début (${i.start}) dépasse la durée de la vidéo.`);
          total = Math.min(e, p.durationSec) - s;
        }
      }
      await mkdir(outDir(), { recursive: true });
      const ext = i.encoder === 'copy' ? (/\.(mp4|mkv|mov|webm)$/i.test(i.input) ? extname(i.input).toLowerCase() : '.mkv') : '.mp4';
      const output = uniqueOutput(outDir(), i.name?.trim() || `${stem(i.input)}_clip`, ext);
      const job: ClipJob = { id: randomUUID(), kind: 'cut', input: i.input, output, status: 'running', startedAt: Date.now(), endedAt: null, pct: 0, error: null };
      addJob(job);
      launch(job, f.path, buildCutArgs({ input: i.input, output, startSec: s, durationSec: total, encoder: i.encoder, quality: i.quality, maxHeight: i.maxHeight, audio: i.audio }), { totalSec: total });
      logger.info('clipping', `Coupe : ${i.input} [${i.start} → ${i.end}] (${i.encoder})`);
      return job;
    },
  );

  reg.handle('clip:cancel', z.object({ jobId: z.string() }), async ({ jobId }) => {
    const p = procs.get(jobId) as (ChildProcess & { markCancelled?: () => void }) | undefined;
    if (!p) return false;
    p.markCancelled?.();
    await stopProc(jobId, false);
    return true;
  });

  const useGpu = (f: Info, enc: ClipEncoder, want: boolean | undefined) => platform === 'win32' && enc !== 'libx264' && enc !== 'copy' && f.gpuCapture === 'ok' && want !== false;
  const captureSrc = (f: Info, i: { fps: number; encoder: ClipEncoder; audioDevice?: string | null; gpuCapture?: boolean }) => ({ platform, fps: i.fps, display: deps.display, audioDevice: i.audioDevice ?? null, gpuCapture: useGpu(f, i.encoder, i.gpuCapture) });
  const capture = z.object({ fps: z.number().int().min(10).max(120), encoder: z.enum(['libx264', 'h264_nvenc', 'hevc_nvenc']), quality: z.number().min(14).max(35), audioDevice: z.string().max(200).nullable().optional(), gpuCapture: z.boolean().optional() });
  const busyCapture = () => {
    if (recording || replay) throw new Error('Une capture est déjà en cours : arrête-la d’abord.');
  };

  reg.handle('clip:rec:start', capture, async (i) => {
    const f = await need();
    busyCapture();
    checkEncoder(f, i.encoder);
    await mkdir(outDir(), { recursive: true });
    const output = uniqueOutput(outDir(), `Enregistrement_${stamp()}`, '.mp4');
    const job: ClipJob = { id: randomUUID(), kind: 'record', input: null, output, status: 'running', startedAt: Date.now(), endedAt: null, pct: null, error: null };
    addJob(job);
    recording = { jobId: job.id, gpu: useGpu(f, i.encoder, i.gpuCapture) };
    await mkdir(deps.tempDir, { recursive: true });
    const tempTs = join(deps.tempDir, `rec_${job.id}.ts`);
    launch(job, f.path, buildRecordArgs(captureSrc(f, i), i.encoder, i.quality, tempTs, f.version), { stdin: true, keepOutput: true, remuxFrom: tempTs, onExit: () => void (recording = null) });
    logger.info('clipping', `Enregistrement d’écran démarré (${i.encoder}, ${i.fps} i/s, capture ${recording.gpu ? 'GPU' : 'GDI'})`);
    return job;
  });
  reg.handle('clip:rec:stop', null, async () => {
    if (!recording) throw new Error('Aucun enregistrement en cours.');
    await stopProc(recording.jobId, true);
    return statusNow();
  });

  const unhotkey = () => {
    if (replay?.hotkeyOk) deps.shortcut?.unregister(REPLAY_HOTKEY);
  };
  async function stopReplay(): Promise<void> {
    if (!replay) return;
    const r = replay;
    replay = null;
    if (r.hotkeyOk) deps.shortcut?.unregister(REPLAY_HOTKEY);
    await new Promise<void>((res) => {
      r.proc.once('close', () => res());
      r.proc.stdin?.write('q\n');
      setTimeout(() => r.proc.kill(), 5000).unref?.();
    });
    await rm(r.dir, { recursive: true, force: true });
  }

  async function saveReplay(seconds: number): Promise<ClipJob> {
    const f = await need();
    if (!replay) throw new Error('Le tampon de rediffusion n’est pas actif.');
    const r = replay;
    const names = (await readdir(r.dir)).filter((n) => /^seg\d+\.ts$/.test(n));
    const segs = (await Promise.all(names.map(async (n) => ({ p: join(r.dir, n), m: (await stat(join(r.dir, n))).mtimeMs, s: (await stat(join(r.dir, n))).size }))))
      .filter((x) => x.m >= r.startedAt - 1000 && x.s > 0)
      .sort((a, b) => a.m - b.m);
    const want = Math.min(segs.length, Math.ceil(Math.min(seconds, r.bufferSec) / SEGMENT_SEC) + 1);
    if (want < 2) throw new Error('Le tampon est encore presque vide : attends quelques secondes.');
    const chosen = segs.slice(-want);
    // Copie instantanée des segments : le tampon continue d'écraser les anciens pendant l'assemblage.
    const snap = join(r.dir, `snap_${Date.now()}`);
    await mkdir(snap);
    const copies: string[] = [];
    for (const [k, s] of chosen.entries()) {
      const to = join(snap, `s${String(k).padStart(3, '0')}.ts`);
      await copyFile(s.p, to);
      copies.push(to);
    }
    const list = join(snap, 'list.txt');
    await writeFile(list, concatList(copies));
    await mkdir(outDir(), { recursive: true });
    const output = uniqueOutput(outDir(), `Replay_${stamp()}`, '.mp4');
    const job: ClipJob = { id: randomUUID(), kind: 'replay-save', input: null, output, status: 'running', startedAt: Date.now(), endedAt: null, pct: null, error: null };
    addJob(job);
    launch(job, f.path, buildConcatArgs(list, output), { onExit: () => void rm(snap, { recursive: true, force: true }) });
    return job;
  }

  reg.handle('clip:replay:start', capture.extend({ bufferSec: z.number().int().min(10).max(600), clipSec: z.number().int().min(5).max(600).optional() }), async (i) => {
    const f = await need();
    busyCapture();
    checkEncoder(f, i.encoder);
    const dir = join(deps.tempDir, 'replay');
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    const proc = spawn(f.path, buildReplayArgs(captureSrc(f, i), i.encoder, i.quality, i.bufferSec, dir), { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
    lowPriority(proc);
    let err = '';
    proc.stderr?.on('data', (b: Buffer) => void (err = (err + b.toString()).slice(-1500)));
    proc.on('close', (code) => {
      if (replay?.proc === proc) {
        // Arrêt inattendu : on le dit, on ne fait pas semblant que le tampon tourne.
        logger.warn('clipping', `Tampon de rediffusion arrêté (code ${code}) : ${err.trim().split('\n').slice(-2).join(' ')}`);
        deps.notify('Tampon de rediffusion arrêté', err.trim().split('\n').pop() ?? `Code ${code}`);
        unhotkey();
        replay = null;
      }
    });
    const clipSec = Math.min(i.clipSec ?? 30, i.bufferSec);
    const hotkeyOk = deps.shortcut?.register(REPLAY_HOTKEY, () => {
      saveReplay(replay?.clipSec ?? clipSec).then((j) => deps.notify('Replay en cours d’enregistrement', basename(j.output))).catch((e: unknown) => deps.notify('Replay impossible', e instanceof Error ? e.message : String(e)));
    }) ?? false;
    replay = { startedAt: Date.now(), bufferSec: i.bufferSec, clipSec, dir, proc, hotkeyOk, fps: i.fps, gpu: useGpu(f, i.encoder, i.gpuCapture) };
    logger.info('clipping', `Tampon de rediffusion démarré : ${i.bufferSec} s gardées, clip de ${clipSec} s, ${i.fps} i/s, ${i.encoder}, capture ${replay.gpu ? 'GPU' : 'GDI'}, raccourci ${hotkeyOk ? REPLAY_HOTKEY : 'indisponible'}`);
    return statusNow();
  });
  reg.handle('clip:replay:stop', null, async () => {
    await stopReplay();
    return statusNow();
  });
  reg.handle('clip:replay:config', z.object({ clipSec: z.number().int().min(5).max(600) }), ({ clipSec }) => {
    if (!replay) throw new Error('Le tampon de rediffusion n’est pas actif.');
    replay.clipSec = Math.min(clipSec, replay.bufferSec);
    return statusNow();
  });
  reg.handle('clip:replay:save', z.object({ seconds: z.number().int().min(5).max(600) }), ({ seconds }) => saveReplay(seconds));

  reg.handle('clip:devices', null, async () => {
    if (platform !== 'win32') return { supported: false, audio: [] as string[] };
    const i = await need();
    const r = await run(i.path, ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], 15_000);
    return { supported: true, audio: parseDshowDevices(r.err).audio };
  });

  reg.handle('clip:history:clear', null, () => {
    store.update((d) => void (d.jobs = d.jobs.filter((j) => j.status === 'running')));
    return true;
  });

  reg.onDispose(() => {
    if (replay) {
      unhotkey();
      replay.proc.kill();
    }
    for (const p of procs.values()) p.kill();
  });
}

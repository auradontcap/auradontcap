import { existsSync } from 'node:fs';
import { cpus } from 'node:os';
import { basename, extname, join } from 'node:path';
import type { ClipEncoder, ProbeInfo } from '../../../shared/types';

export const VIDEO_EXT = /\.(mp4|mkv|mov|avi|webm|flv|ts|m4v|wmv|mpg|mpeg)$/i;


export function parseTime(s: string): number | null {
  const t = s.trim();
  if (!/^\d+(\.\d+)?$|^(\d+:){1,2}\d+(\.\d+)?$/.test(t)) return null;
  const parts = t.split(':').map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return null;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

export function fmtTime(sec: number): string {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = (s % 60).toFixed(1).padStart(4, '0');
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${r}`;
}

/** Sortie de `ffmpeg -version`. */
export const parseVersion = (out: string): string | null => /^ffmpeg version (\S+)/m.exec(out)?.[1] ?? null;

/** Encodeurs compilés dans cette version (ne prouve pas qu'ils fonctionnent : voir le test réel dans le module). */
export function parseEncoders(out: string): { libx264: boolean; h264_nvenc: boolean; hevc_nvenc: boolean } {
  const has = (n: string) => new RegExp(`^\\s*V\\S*\\s+${n}\\s`, 'm').test(out);
  return { libx264: has('libx264'), h264_nvenc: has('h264_nvenc'), hevc_nvenc: has('hevc_nvenc') };
}

/** Lit le bloc `-progress pipe:1` ; renvoie la position de sortie en secondes. */
export function parseProgressSec(chunk: string): number | null {
  let last: number | null = null;
  for (const m of chunk.matchAll(/^out_time_(?:us|ms)=(\d+)$/gm)) last = Number(m[1]) / 1_000_000;
  return last;
}

export function parseProbe(json: string): ProbeInfo {
  const empty: ProbeInfo = { durationSec: null, width: null, height: null, fps: null, videoCodec: null, audioCodec: null, sizeBytes: null };
  let j: { format?: { duration?: string; size?: string }; streams?: { codec_type?: string; codec_name?: string; width?: number; height?: number; avg_frame_rate?: string }[] };
  try {
    j = JSON.parse(json);
  } catch {
    return empty;
  }
  const v = j.streams?.find((s) => s.codec_type === 'video');
  const a = j.streams?.find((s) => s.codec_type === 'audio');
  const num = (x: string | undefined) => (x !== undefined && Number.isFinite(Number(x)) ? Number(x) : null);
  let fps: number | null = null;
  const fr = /^(\d+)\/(\d+)$/.exec(v?.avg_frame_rate ?? '');
  if (fr && Number(fr[2]) > 0) fps = Math.round((Number(fr[1]) / Number(fr[2])) * 100) / 100;
  return { durationSec: num(j.format?.duration), width: v?.width ?? null, height: v?.height ?? null, fps, videoCodec: v?.codec_name ?? null, audioCodec: a?.codec_name ?? null, sizeBytes: num(j.format?.size) };
}

/** Périphériques DirectShow (Windows) listés par `ffmpeg -list_devices true -f dshow -i dummy` (sortie sur stderr). */
export function parseDshowDevices(stderr: string): { audio: string[]; video: string[] } {
  const audio: string[] = [];
  const video: string[] = [];
  for (const m of stderr.matchAll(/"([^"]+)"\s+\((audio|video)\)/g)) (m[2] === 'audio' ? audio : video).push(m[1]!);
  return { audio, video };
}

export interface CutOptions {
  input: string;
  output: string;
  startSec: number;
  /** Durée en secondes (fin − début). */
  durationSec: number;
  encoder: ClipEncoder;
  /** 14 (excellent) à 35 (léger) ; ignoré en copie. */
  quality: number;
  maxHeight: number | null;
  audio: boolean;
}

const NV = ['-preset', 'p5', '-rc', 'vbr', '-b:v', '0'] as const;

export interface VideoOpts {
  /** Capture/replay en direct pendant qu'on joue : réglages les plus légers possibles. */
  live?: boolean;
  /** Les images arrivent déjà dans la mémoire de la carte graphique (ddagrab) : aucune conversion côté processeur. */
  gpuFrames?: boolean;
}
/** Threads x264 réservés à la capture : au plus un quart des cœurs, pour ne pas concurrencer le jeu. */
export const liveThreads = (n: number = cpus().length): number => Math.max(1, Math.min(4, Math.floor(n / 4)));

/** Arguments d'encodage vidéo communs (coupe, capture, replay). */
export function videoArgs(enc: ClipEncoder, quality: number, o: VideoOpts = {}): string[] {
  const q = String(Math.min(35, Math.max(14, Math.round(quality))));
  const pix = o.gpuFrames ? [] : ['-pix_fmt', 'yuv420p'];
  const nv = o.live ? ['-preset', 'p4', '-rc', 'vbr', '-b:v', '0', '-maxrate', '60M', '-bufsize', '120M', '-bf', '0'] : NV;
  switch (enc) {
    case 'copy':
      return ['-c:v', 'copy'];
    case 'libx264':
      return o.live
        ? ['-c:v', 'libx264', '-preset', 'ultrafast', '-threads', String(liveThreads()), '-crf', q, '-pix_fmt', 'yuv420p']
        : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', q, '-pix_fmt', 'yuv420p'];
    case 'h264_nvenc':
      return ['-c:v', 'h264_nvenc', ...nv, '-cq', q, ...pix];
    case 'hevc_nvenc':
      return ['-c:v', 'hevc_nvenc', ...nv, '-cq', q, '-tag:v', 'hvc1', ...pix];
  }
}

export function buildCutArgs(o: CutOptions): string[] {
  const a = ['-hide_banner', '-nostdin', '-n', '-progress', 'pipe:1', '-nostats', '-ss', o.startSec.toFixed(3), '-i', o.input, '-t', o.durationSec.toFixed(3)];
  if (o.encoder === 'copy') a.push('-c', 'copy', '-avoid_negative_ts', 'make_zero');
  else {
    if (o.maxHeight) a.push('-vf', `scale=-2:min(ih\\,${Math.round(o.maxHeight)})`);
    a.push(...videoArgs(o.encoder, o.quality));
    a.push(...(o.audio ? ['-c:a', 'aac', '-b:a', '160k'] : ['-an']));
  }
  if (o.encoder === 'copy' && !o.audio) a.push('-an');
  a.push('-movflags', '+faststart', o.output);
  return a;
}

export interface CaptureSource {
  platform: NodeJS.Platform;
  fps: number;
  /** Écran X11 (développement/tests Linux uniquement), ex. « :99 ». */
  display?: string;
  audioDevice?: string | null;
  /** Capture par Desktop Duplication (ddagrab) : les images restent sur la carte graphique jusqu'à NVENC. */
  gpuCapture?: boolean;
}

/** Entrée de capture d'écran : GDI sous Windows. L'entrée x11grab ne sert qu'aux tests sous Linux. */
export function captureInput(src: CaptureSource): string[] {
  const out: string[] = [];
  if (src.platform === 'win32' && src.gpuCapture) out.push('-f', 'lavfi', '-i', `ddagrab=output_idx=0:framerate=${src.fps}:draw_mouse=1`);
  // thread_queue_size : seulement sur les entrées qui le gèrent (gdigrab, dshow) ; le filtre lavfi/ddagrab le refuse.
  else if (src.platform === 'win32') out.push('-thread_queue_size', '1024', '-f', 'gdigrab', '-framerate', String(src.fps), '-draw_mouse', '1', '-i', 'desktop');
  else out.push('-f', 'x11grab', '-framerate', String(src.fps), '-i', src.display ?? process.env.DISPLAY ?? ':0');
  if (src.audioDevice && src.platform === 'win32') out.push('-thread_queue_size', '1024', '-rtbufsize', '256M', '-f', 'dshow', '-i', `audio=${src.audioDevice}`);
  return out;
}

const vopts = (src: CaptureSource, enc: ClipEncoder): VideoOpts => ({ live: true, gpuFrames: !!src.gpuCapture && src.platform === 'win32' && enc !== 'libx264' });

/** Cadence constante en sortie : `-fps_mode` depuis FFmpeg 5.1, `-vsync` avant. Version inconnue (build git) : récent. */
export function cfrArgs(version: string | null): string[] {
  const m = /^(\d+)\.(\d+)/.exec(version ?? '');
  const old = m ? Number(m[1]) < 5 || (Number(m[1]) === 5 && Number(m[2]) < 1) : false;
  return old ? ['-vsync', 'cfr'] : ['-fps_mode', 'cfr'];
}

/**
 * Enregistrement : écrit en MPEG-TS (même chaîne que le tampon de replay, dont la lecture est fluide), avec une cadence
 * constante et une image clé toutes les 2 s ; le fichier .mp4 final est produit à l'arrêt par une copie sans ré-encodage.
 */
export function buildRecordArgs(src: CaptureSource, enc: Exclude<ClipEncoder, 'copy'>, quality: number, tempTs: string, version: string | null = null): string[] {
  const a = ['-hide_banner', '-n', '-progress', 'pipe:1', '-nostats', ...captureInput(src), ...videoArgs(enc, quality, vopts(src, enc)), ...cfrArgs(version), '-g', String(src.fps * SEGMENT_SEC)];
  if (src.audioDevice && src.platform === 'win32') a.push('-c:a', 'aac', '-b:a', '160k');
  a.push('-f', 'mpegts', tempTs);
  return a;
}

/** Copie le MPEG-TS en MP4 sans ré-encoder (timestamps régénérés). */
export const buildRemuxArgs = (input: string, output: string): string[] => ['-hide_banner', '-nostdin', '-n', '-fflags', '+genpts', '-i', input, '-c', 'copy', '-movflags', '+faststart', output];

export const SEGMENT_SEC = 2;
export const segmentCount = (bufferSec: number): number => Math.ceil(bufferSec / SEGMENT_SEC) + 2;

/** Tampon circulaire : segments MPEG-TS de 2 s réécrits en boucle (la durée gardée est donc bornée sur disque). */
export function buildReplayArgs(src: CaptureSource, enc: Exclude<ClipEncoder, 'copy'>, quality: number, bufferSec: number, dir: string): string[] {
  const a = ['-hide_banner', '-nostats', '-progress', 'pipe:1', ...captureInput(src), ...videoArgs(enc, quality, vopts(src, enc)), '-g', String(src.fps * SEGMENT_SEC)];
  if (src.audioDevice && src.platform === 'win32') a.push('-c:a', 'aac', '-b:a', '160k');
  a.push('-f', 'segment', '-segment_time', String(SEGMENT_SEC), '-segment_wrap', String(segmentCount(bufferSec)), '-reset_timestamps', '1', '-segment_format', 'mpegts', join(dir, 'seg%03d.ts'));
  return a;
}

/** Liste pour le démultiplexeur concat (guillemets simples échappés). */
export const concatList = (files: string[]): string => files.map((f) => `file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n') + '\n';

export const buildConcatArgs = (list: string, output: string): string[] => ['-hide_banner', '-nostdin', '-n', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', output];


export function uniqueOutput(dir: string, base: string, ext: string, exists: (p: string) => boolean = existsSync): string {
  const clean = base.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim().slice(0, 120) || 'clip';
  let p = join(dir, `${clean}${ext}`);
  for (let i = 2; exists(p) && i < 10_000; i++) p = join(dir, `${clean}_${i}${ext}`);
  return p;
}

export const stem = (p: string): string => basename(p, extname(p));

/** Test réel de la capture GPU : 1 s de ddagrab encodée par NVENC, sans écrire de fichier. */
export const gpuCaptureTestArgs = (enc: 'h264_nvenc' | 'hevc_nvenc'): string[] => [
  '-hide_banner', '-nostdin', '-f', 'lavfi', '-i', 'ddagrab=output_idx=0:framerate=30:draw_mouse=0', '-t', '1', '-c:v', enc, '-preset', 'p4', '-f', 'null', '-',
];

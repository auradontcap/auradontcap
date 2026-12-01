import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ClipJob, ClipStatus, ProbeInfo } from '../src/shared/types';
import { Logger } from '../src/main/core/logger';
import { Registry } from '../src/main/core/registry';
import { registerClippingModule } from '../src/main/modules/clipping';
import {
  buildCutArgs, buildRecordArgs, buildReplayArgs, concatList, fmtTime, parseDshowDevices, parseEncoders, parseProbe, parseProgressSec, parseTime, parseVersion, segmentCount, uniqueOutput, videoArgs,
} from '../src/main/modules/clipping/ffmpeg';

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe('analyse et arguments FFmpeg', () => {
  it('lit les temps', () => {
    expect(parseTime('90')).toBe(90);
    expect(parseTime('1:30')).toBe(90);
    expect(parseTime('01:02:03.5')).toBe(3723.5);
    for (const bad of ['', 'abc', '1:2:3:4', '-5', '1;30', '1:30 ; rm']) expect(parseTime(bad)).toBeNull();
    expect(fmtTime(3723.5)).toBe('01:02:03.5');
  });
  it('lit la version, les encodeurs et la progression', () => {
    expect(parseVersion('ffmpeg version 7.1-full_build Copyright')).toBe('7.1-full_build');
    expect(parseVersion('autre chose')).toBeNull();
    const enc = parseEncoders(' V....D libx264              libx264 H.264\n V....D h264_nvenc           NVIDIA\n V....D av1_nvenc x');
    expect(enc).toEqual({ libx264: true, h264_nvenc: true, hevc_nvenc: false });
    expect(parseProgressSec('frame=10\nout_time_us=1500000\nprogress=continue\n')).toBe(1.5);
    expect(parseProgressSec('rien')).toBeNull();
  });
  it('lit ffprobe', () => {
    const p = parseProbe(JSON.stringify({ format: { duration: '12.5', size: '1000' }, streams: [{ codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, avg_frame_rate: '60000/1001' }, { codec_type: 'audio', codec_name: 'aac' }] }));
    expect(p).toEqual({ durationSec: 12.5, width: 1920, height: 1080, fps: 59.94, videoCodec: 'h264', audioCodec: 'aac', sizeBytes: 1000 });
    expect(parseProbe('pas du json').durationSec).toBeNull();
  });
  it('liste les périphériques DirectShow', () => {
    const t = '[dshow @ 0] "Microphone (Realtek)" (audio)\n[dshow @ 0]   Alternative name "@device"\n[dshow @ 0] "Logitech Webcam" (video)\n[dshow @ 0] "Stereo Mix" (audio)';
    expect(parseDshowDevices(t)).toEqual({ audio: ['Microphone (Realtek)', 'Stereo Mix'], video: ['Logitech Webcam'] });
  });
  it('construit une coupe sans perte ou ré-encodée, sans shell', () => {
    const base = { input: 'C:\\v\\a b.mp4', output: 'C:\\o\\x.mp4', startSec: 5, durationSec: 10, quality: 20, maxHeight: null, audio: true };
    const copy = buildCutArgs({ ...base, encoder: 'copy' });
    expect(copy).toContain('copy');
    expect(copy).toContain('C:\\v\\a b.mp4');
    expect(copy).not.toContain('-crf');
    const nv = buildCutArgs({ ...base, encoder: 'h264_nvenc', maxHeight: 720 });
    expect(nv.join(' ')).toContain('h264_nvenc');
    expect(nv.join(' ')).toContain('-cq 20');
    expect(nv.join(' ')).toContain('scale=-2:min(ih\\,720)');
    expect(buildCutArgs({ ...base, encoder: 'libx264', audio: false })).toContain('-an');
  });
  it('borne la qualité', () => {
    expect(videoArgs('libx264', 5)).toContain('14');
    expect(videoArgs('libx264', 99)).toContain('35');
  });
  it('capture : GDI sous Windows, audio DirectShow optionnel', () => {
    const w = buildRecordArgs({ platform: 'win32', fps: 60, audioDevice: 'Micro (X)' }, 'h264_nvenc', 20, 'C:\\o\\r.mp4');
    expect(w.join(' ')).toContain('-f gdigrab -framerate 60');
    expect(w).toContain('audio=Micro (X)');
    expect(buildRecordArgs({ platform: 'win32', fps: 30 }, 'libx264', 20, 'x.mp4').join(' ')).not.toContain('dshow');
  });
  it('tampon circulaire : nombre de segments borné par la durée', () => {
    expect(segmentCount(30)).toBe(17);
    const a = buildReplayArgs({ platform: 'win32', fps: 60 }, 'h264_nvenc', 20, 30, 'C:\\t');
    expect(a).toContain('-segment_wrap');
    expect(a[a.indexOf('-segment_wrap') + 1]).toBe('17');
  });
  it('échappe la liste concat et ne remplace jamais un fichier', () => {
    expect(concatList(["C:\\a\\it's.ts"])).toBe("file 'C:/a/it'\\''s.ts'\n");
    const taken = new Set([join('d', 'clip.mp4'), join('d', 'clip_2.mp4')]);
    expect(uniqueOutput('d', 'clip', '.mp4', (p) => taken.has(p))).toBe(join('d', 'clip_3.mp4'));
    expect(uniqueOutput('d', 'a/b:c*?', '.mp4', () => false)).toBe(join('d', 'a_b_c__.mp4'));
  });
});

describe.skipIf(!hasFfmpeg)('module clipping avec un vrai FFmpeg', () => {
  let dir: string;
  let src: string;
  let reg: Registry;
  const events: unknown[] = [];
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'aura-clip-'));
    src = join(dir, 'source.mp4');
    execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25:duration=6', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', src]);
    reg = new Registry({ logger: new Logger(join(dir, 'logs')), paths: { data: join(dir, 'data') }, emit: (_c, p) => void events.push(p), confirm: async () => true });
    registerClippingModule(reg, { defaultOutputDir: join(dir, 'out'), tempDir: join(dir, 'tmp'), notify: vi.fn(), candidates: [] });
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const call = async <T>(ch: string, p?: unknown): Promise<{ ok: boolean; data: T; error?: string }> => (await reg.invoke(ch, p)) as never;
  const waitJob = async (id: string, ms = 20_000): Promise<ClipJob> => {
    const t0 = Date.now();
    for (;;) {
      const j = (await call<ClipStatus>('clip:status')).data.jobs.find((x) => x.id === id)!;
      if (j.status !== 'running' || Date.now() - t0 > ms) return j;
      await new Promise((r) => setTimeout(r, 100));
    }
  };

  it('détecte FFmpeg et teste vraiment les encodeurs', async () => {
    const s = (await call<ClipStatus>('clip:status')).data;
    expect(s.ffmpeg?.version).toBeTruthy();
    expect(s.ffmpeg?.probe).toBe(true);
    expect(s.ffmpeg?.encoders.libx264).toBe('ok');
    
    expect(['ok', 'broken', 'absent']).toContain(s.ffmpeg?.encoders.h264_nvenc);
  });
  it('analyse une vidéo', async () => {
    const p = (await call<ProbeInfo>('clip:probe', { path: src })).data;
    expect(p.width).toBe(320);
    expect(p.durationSec).toBeGreaterThan(5.5);
    expect(p.audioCodec).toBe('aac');
  });
  it('coupe sans perte et produit un fichier lisible de la bonne durée', async () => {
    const r = await call<ClipJob>('clip:cut', { input: src, start: '1', end: '4', encoder: 'copy', quality: 20, maxHeight: null, audio: true, name: 'copie' });
    expect(r.ok).toBe(true);
    const j = await waitJob(r.data.id);
    expect(j.status).toBe('done');
    expect(existsSync(j.output)).toBe(true);
    const d = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', j.output]).toString());
    expect(d).toBeGreaterThan(2);
    expect(d).toBeLessThan(4.5);
  });
  it('ré-encode en x264 avec réduction de hauteur', async () => {
    const r = await call<ClipJob>('clip:cut', { input: src, start: '0', end: '2', encoder: 'libx264', quality: 28, maxHeight: 144, audio: true });
    const j = await waitJob(r.data.id);
    expect(j.status).toBe('done');
    const h = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=height', '-of', 'csv=p=0', j.output]).toString().trim();
    expect(h).toBe('144');
  });
  it('n’écrase jamais un fichier existant', async () => {
    const a = (await call<ClipJob>('clip:cut', { input: src, start: '0', end: '1', encoder: 'copy', quality: 20, maxHeight: null, audio: true, name: 'meme-nom' })).data;
    await waitJob(a.id);
    const b = (await call<ClipJob>('clip:cut', { input: src, start: '0', end: '1', encoder: 'copy', quality: 20, maxHeight: null, audio: true, name: 'meme-nom' })).data;
    await waitJob(b.id);
    expect(a.output).not.toBe(b.output);
    expect(existsSync(a.output) && existsSync(b.output)).toBe(true);
  });
  it('refuse les entrées invalides', async () => {
    const base = { input: src, start: '1', end: '3', encoder: 'copy', quality: 20, maxHeight: null, audio: true };
    expect((await call('clip:cut', { ...base, start: '3', end: '1' })).ok).toBe(false);
    expect((await call('clip:cut', { ...base, start: '1;rm' })).ok).toBe(false);
    expect((await call('clip:cut', { ...base, start: '99', end: '100' })).error).toMatch(/dépasse/);
    expect((await call('clip:cut', { ...base, input: join(dir, 'absent.mp4') })).ok).toBe(false);
    expect((await call('clip:cut', { ...base, input: join(dir, 'x.exe') })).ok).toBe(false);
  });
  it('refuse un encodeur qui ne fonctionne pas, sans lancer FFmpeg', async () => {
    const s = (await call<ClipStatus>('clip:status')).data;
    if (s.ffmpeg?.encoders.h264_nvenc === 'ok') return; 
    const r = await call('clip:cut', { input: src, start: '0', end: '1', encoder: 'h264_nvenc', quality: 20, maxHeight: null, audio: true });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/NVIDIA|ne fonctionne pas|indisponible/);
  });
  it('rejette un chemin ffmpeg personnalisé qui n’est pas FFmpeg', async () => {
    expect((await call('clip:setup', { ffmpegPath: '/bin/ls' })).ok).toBe(false);
    expect((await call('clip:setup', { ffmpegPath: 'ffmpeg' })).ok).toBe(false);
  });
  it('arrêter un enregistrement inexistant renvoie une erreur claire', async () => {
    expect((await call('clip:rec:stop')).error).toMatch(/Aucun enregistrement/);
  });
  it('conserve l’historique et le vide', async () => {
    expect((await call<ClipStatus>('clip:status')).data.jobs.length).toBeGreaterThan(2);
    await call('clip:history:clear');
    expect((await call<ClipStatus>('clip:status')).data.jobs).toHaveLength(0);
    expect(statSync(join(dir, 'out')).isDirectory()).toBe(true);
  });
});


describe.skipIf(!hasFfmpeg || !process.env.AURA_TEST_DISPLAY)('capture réelle (x11grab, test Linux)', () => {
  let dir: string;
  let reg: Registry;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'aura-cap-'));
    reg = new Registry({ logger: new Logger(join(dir, 'logs')), paths: { data: join(dir, 'data') }, emit: () => undefined, confirm: async () => true });
    registerClippingModule(reg, { defaultOutputDir: join(dir, 'out'), tempDir: join(dir, 'tmp'), notify: vi.fn(), candidates: [], platform: 'linux', display: process.env.AURA_TEST_DISPLAY });
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const call = async <T>(ch: string, p?: unknown): Promise<{ ok: boolean; data: T; error?: string }> => (await reg.invoke(ch, p)) as never;
  const dur = (f: string) => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString());
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const settle = async (id: string) => {
    for (let i = 0; i < 100; i++) {
      const j = (await call<ClipStatus>('clip:status')).data.jobs.find((x) => x.id === id)!;
      if (j.status !== 'running') return j;
      await wait(100);
    }
    throw new Error('timeout');
  };

  it('enregistre l’écran puis s’arrête proprement en produisant un MP4 lisible', async () => {
    const j = (await call<ClipJob>('clip:rec:start', { fps: 15, encoder: 'libx264', quality: 28 })).data;
    expect((await call('clip:rec:start', { fps: 15, encoder: 'libx264', quality: 28 })).error).toMatch(/déjà en cours/);
    await wait(3000);
    await call('clip:rec:stop');
    const done = await settle(j.id);
    expect(done.status).toBe('done');
    expect(dur(done.output)).toBeGreaterThan(1.5);
  }, 30_000);

  it('l’enregistrement est à cadence constante (pas de saccades) et le fichier brut temporaire est supprimé', async () => {
    const j = (await call<ClipJob>('clip:rec:start', { fps: 30, encoder: 'libx264', quality: 28 })).data;
    await wait(4000);
    await call('clip:rec:stop');
    const done = await settle(j.id);
    expect(done.status).toBe('done');
    const out = execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames,r_frame_rate,avg_frame_rate:format=duration', '-of', 'json', done.output]).toString();
    const pj = JSON.parse(out) as { streams: { nb_read_frames: string; r_frame_rate: string; avg_frame_rate: string }[]; format: { duration: string } };
    const frames = Number(pj.streams[0]!.nb_read_frames);
    const d = Number(pj.format.duration);
    expect(frames / d).toBeGreaterThan(26);
    expect(frames / d).toBeLessThan(34);
    expect(pj.streams[0]!.r_frame_rate).toBe('30/1');
    expect(pj.streams[0]!.avg_frame_rate).toBe('30/1');
    expect(existsSync(join(dir, 'tmp', `rec_${j.id}.ts`))).toBe(false);
  }, 30_000);

  it('tampon de rediffusion : sauvegarde les dernières secondes', async () => {
    expect((await call('clip:replay:save', { seconds: 5 })).error).toMatch(/pas actif/);
    const started = (await call<ClipStatus>('clip:replay:start', { fps: 15, encoder: 'libx264', quality: 28, bufferSec: 10, clipSec: 5 })).data;
    expect(started.replay).toMatchObject({ bufferSec: 10, clipSec: 5, gpu: false });
    expect((await call<ClipStatus>('clip:replay:config', { clipSec: 8 })).data.replay!.clipSec).toBe(8);
    expect((await call<ClipStatus>('clip:replay:config', { clipSec: 60 })).data.replay!.clipSec).toBe(10); // plafonné à la durée gardée
    await wait(7000);
    const j = (await call<ClipJob>('clip:replay:save', { seconds: 5 })).data;
    const done = await settle(j.id);
    expect(done.status).toBe('done');
    const d = dur(done.output);
    expect(d).toBeGreaterThan(3);
    expect(d).toBeLessThan(9);
    const st = await call<ClipStatus>('clip:replay:stop');
    expect(st.data.replay).toBeNull();
  }, 40_000);
});


import { buildRecordArgs, buildRemuxArgs, captureInput, cfrArgs, gpuCaptureTestArgs, liveThreads, videoArgs } from '../src/main/modules/clipping/ffmpeg';

describe('capture GPU et impact sur le jeu', () => {
  it('ddagrab (Windows) garde les images sur la carte graphique : pas de conversion yuv420p côté processeur', () => {
    const src = { platform: 'win32' as const, fps: 60, gpuCapture: true };
    expect(captureInput(src).join(' ')).toContain('ddagrab=output_idx=0:framerate=60');
    const a = videoArgs('h264_nvenc', 21, { live: true, gpuFrames: true });
    expect(a).toContain('h264_nvenc');
    expect(a).not.toContain('-pix_fmt');
  });
  it('sans capture GPU, GDI + NVENC convertit en yuv420p', () => {
    expect(captureInput({ platform: 'win32', fps: 60 }).join(' ')).toContain('gdigrab');
    expect(videoArgs('h264_nvenc', 21, { live: true })).toContain('yuv420p');
  });
  it('le direct utilise des réglages légers : NVENC p4 sans B-frames et débit plafonné ; x264 ultrarapide à threads limités', () => {
    const nv = videoArgs('h264_nvenc', 21, { live: true });
    expect(nv).toEqual(expect.arrayContaining(['-preset', 'p4', '-bf', '0', '-maxrate', '60M']));
    const x = videoArgs('libx264', 21, { live: true });
    expect(x).toEqual(expect.arrayContaining(['ultrafast', '-threads']));
    expect(videoArgs('libx264', 21)).toContain('veryfast'); // la coupe hors direct garde la qualité
  });
  it('threads de capture : au plus un quart des cœurs, entre 1 et 4', () => {
    expect([liveThreads(2), liveThreads(8), liveThreads(16), liveThreads(64)]).toEqual([1, 2, 4, 4]);
  });
  it('le test de capture GPU encode vraiment une seconde', () => {
    expect(gpuCaptureTestArgs('h264_nvenc')).toEqual(expect.arrayContaining(['ddagrab=output_idx=0:framerate=30:draw_mouse=0', '-c:v', 'h264_nvenc', '-t', '1']));
  });
});

describe('enregistrement : chaîne anti-saccades', () => {
  it('thread_queue_size est placé avant gdigrab et dshow, jamais avant ddagrab', () => {
    const g = captureInput({ platform: 'win32', fps: 60, audioDevice: 'Micro' });
    expect(g.indexOf('-thread_queue_size')).toBeLessThan(g.indexOf('gdigrab'));
    expect(g.lastIndexOf('-thread_queue_size')).toBeLessThan(g.indexOf('dshow'));
    const d = captureInput({ platform: 'win32', fps: 120, gpuCapture: true, audioDevice: 'Micro' });
    expect(d.slice(0, d.indexOf('ddagrab=output_idx=0:framerate=120:draw_mouse=1')).includes('-thread_queue_size')).toBe(false);
    expect(d.lastIndexOf('-thread_queue_size')).toBeLessThan(d.indexOf('dshow'));
  });
  it('écrit en MPEG-TS à cadence constante avec image clé toutes les 2 s, puis remuxe sans ré-encodage', () => {
    const a = buildRecordArgs({ platform: 'win32', fps: 60, gpuCapture: true }, 'h264_nvenc', 21, 'x.ts', '7.1-full_build');
    expect(a).toEqual(expect.arrayContaining(['-fps_mode', 'cfr', '-g', '120', '-f', 'mpegts', 'x.ts']));
    expect(a).not.toContain('-thread_queue_size'); // refusé par l'entrée lavfi (ddagrab)
    expect(a).not.toContain('+faststart');
    expect(buildRemuxArgs('x.ts', 'y.mp4')).toEqual(expect.arrayContaining(['-c', 'copy', '+faststart', 'y.mp4']));
  });
  it('FFmpeg ancien : -vsync ; récent ou inconnu : -fps_mode', () => {
    expect(cfrArgs('4.4.2')).toEqual(['-vsync', 'cfr']);
    expect(cfrArgs('5.0.1')).toEqual(['-vsync', 'cfr']);
    expect(cfrArgs('5.1')).toEqual(['-fps_mode', 'cfr']);
    expect(cfrArgs('7.1-full_build-www.gyan.dev')).toEqual(['-fps_mode', 'cfr']);
    expect(cfrArgs('N-117000-gabc')).toEqual(['-fps_mode', 'cfr']);
    expect(cfrArgs(null)).toEqual(['-fps_mode', 'cfr']);
  });
});

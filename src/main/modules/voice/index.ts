import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { cpus } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import { z } from 'zod';
import type { SttEngine, Transcription, VoiceSettings, VoiceStatus } from '../../../shared/types';
import type { Registry } from '../../core/registry';
import { JsonStore } from '../../core/store';
import { UnsupportedPlatformError, isWindows, runPowerShell } from '../security/powershell';
import { LANG, WAV_MAX_BYTES, WINDOWS_CULTURES_SCRIPT, WINDOWS_STT_SCRIPT, cleanWhisperOutput, isHallucination, looksLikeWav, whisperArgs } from './stt';

export interface VoiceDeps {
  tempDir: string;
  
  runWindows?: (script: string, env: Record<string, string>) => Promise<string>;
  platform?: NodeJS.Platform;
  
  cloud?: { keyFor: () => string | null; noteSent: (category: string, approx: number) => void; fetchImpl?: typeof fetch; endpoint?: string };
}

export const CLOUD_ENDPOINT = 'https://api.groq.com/openai/v1/audio/transcriptions';
export const CLOUD_MODEL = 'whisper-large-v3-turbo';

const DEFAULTS: VoiceSettings = { engine: 'cloud', whisperPath: null, modelPath: null, language: 'fr', wakeWord: 'aura', autoSend: true, cloudConsent: false, speakReplies: true };
const MIN_MODEL_BYTES = 5 * 1024 * 1024;
const exe = (file: string, args: string[], timeout: number) =>
  new Promise<{ code: number; out: string; err: string }>((resolve) => {
    execFile(file, args, { timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (e, out, err) => {
      const code = e ? (typeof (e as { code?: unknown }).code === 'number' ? (e as { code: number }).code : 1) : 0;
      resolve({ code, out: String(out), err: String(err) });
    });
  });
const fileSize = (p: string) => stat(p).then((s) => (s.isFile() ? s.size : -1), () => -1);

const WHISPER_NAME = /^(whisper[\w.-]*|main)(\.exe)?$/i;

export function registerVoiceModule(reg: Registry, deps: VoiceDeps): void {
  const { logger, paths } = reg.services;
  const platform = deps.platform ?? process.platform;
  const store = new JsonStore<{ settings: VoiceSettings }>(join(paths.data, 'voice.json'), { settings: DEFAULTS });
  const settings = (): VoiceSettings => ({ ...DEFAULTS, ...store.get().settings });
  const runWin = deps.runWindows ?? ((s, env) => runPowerShell(s, env, 90_000));

  async function whisperState(s: VoiceSettings): Promise<VoiceStatus['whisper']> {
    const exeOk = !!s.whisperPath && (await fileSize(s.whisperPath)) > 0;
    const modelOk = !!s.modelPath && (await fileSize(s.modelPath)) >= MIN_MODEL_BYTES;
    const problem = !s.whisperPath ? 'Indique le programme whisper.cpp (whisper-cli.exe).' : !exeOk ? 'Le programme whisper.cpp est introuvable à cet emplacement.' : !s.modelPath ? 'Indique un modèle Whisper (fichier ggml-….bin).' : !modelOk ? 'Le fichier modèle est introuvable ou trop petit.' : null;
    return { exeOk, modelOk, ready: exeOk && modelOk, problem };
  }
  async function windowsState(): Promise<VoiceStatus['windows']> {
    if (platform !== 'win32') return { available: false, cultures: [], problem: 'Moteur intégré disponible seulement sous Windows.' };
    try {
      const cultures = (await runWin(WINDOWS_CULTURES_SCRIPT, {})).split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
      return { available: cultures.length > 0, cultures, problem: cultures.length ? null : 'Aucun module de reconnaissance vocale installé dans Windows.' };
    } catch (e) {
      return { available: false, cultures: [], problem: e instanceof Error ? e.message : String(e) };
    }
  }

  function cloudState(s: VoiceSettings): VoiceStatus['cloud'] {
    const hasKey = !!deps.cloud?.keyFor();
    const problem = !hasKey ? 'Ajoute d’abord ta clé Groq (Configurer mon IA, fournisseur Groq).' : !s.cloudConsent ? 'Coche l’autorisation d’envoyer l’audio à Groq pour la transcription.' : null;
    return { hasKey, consent: s.cloudConsent, problem };
  }

  async function status(): Promise<VoiceStatus> {
    const s = settings();
    const [whisper, win] = await Promise.all([whisperState(s), windowsState()]);
    const cloud = cloudState(s);
    const langOk = win.cultures.some((c) => c.toLowerCase().startsWith(s.language.toLowerCase()));
    const ready = s.engine === 'cloud' ? !cloud.problem : s.engine === 'windows' ? win.available && langOk : whisper.ready;
    const problem = ready ? null : s.engine === 'cloud' ? cloud.problem : s.engine === 'windows' ? (win.problem ?? `Windows n’a pas de reconnaissance vocale pour « ${s.language} » (installe le pack de langue avec la parole).`) : whisper.problem;
    return { settings: s, whisper, windows: win, cloud, ready, problem };
  }

  reg.handle('voice:status', null, status);

  reg.handle(
    'voice:setup',
    z.object({
      engine: z.enum(['cloud', 'whisper', 'windows']).optional(),
      cloudConsent: z.boolean().optional(),
      speakReplies: z.boolean().optional(),
      whisperPath: z.string().max(500).nullable().optional(),
      modelPath: z.string().max(500).nullable().optional(),
      language: z.string().regex(LANG).optional(),
      wakeWord: z.string().trim().min(2).max(30).optional(),
      autoSend: z.boolean().optional(),
    }),
    async (i) => {
      if (i.whisperPath) {
        if (!isAbsolute(i.whisperPath) || !WHISPER_NAME.test(basename(i.whisperPath))) throw new Error('Indique le chemin complet de whisper-cli.exe (ou main.exe de whisper.cpp).');
        if ((await fileSize(i.whisperPath)) <= 0) throw new Error('Ce fichier n’existe pas.');
        const r = await exe(i.whisperPath, ['-h'], 10_000);
        if (!/whisper|usage/i.test(r.out + r.err)) throw new Error('Ce programme ne répond pas comme whisper.cpp.');
      }
      if (i.modelPath) {
        if (!isAbsolute(i.modelPath) || !/\.bin$/i.test(i.modelPath)) throw new Error('Le modèle est un fichier .bin (ex. ggml-small.bin) à indiquer avec son chemin complet.');
        if ((await fileSize(i.modelPath)) < MIN_MODEL_BYTES) throw new Error('Ce fichier modèle est introuvable ou trop petit pour être un modèle Whisper.');
      }
      store.update((d) => {
        d.settings = { ...DEFAULTS, ...d.settings };
        if (i.engine) d.settings.engine = i.engine;
        if (i.whisperPath !== undefined) d.settings.whisperPath = i.whisperPath;
        if (i.modelPath !== undefined) d.settings.modelPath = i.modelPath;
        if (i.language) d.settings.language = i.language;
        if (i.wakeWord) d.settings.wakeWord = i.wakeWord;
        if (i.autoSend !== undefined) d.settings.autoSend = i.autoSend;
        if (i.cloudConsent !== undefined) d.settings.cloudConsent = i.cloudConsent;
        if (i.speakReplies !== undefined) d.settings.speakReplies = i.speakReplies;
      });
      return status();
    },
  );

  /** Whisper hébergé par Groq (compatible OpenAI). L'audio n'est envoyé que si l'utilisateur l'a autorisé. */
  async function cloudTranscribe(wav: Buffer, language: string, key: string): Promise<string> {
    const f = deps.cloud?.fetchImpl ?? fetch;
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'voix.wav');
    form.append('model', CLOUD_MODEL);
    form.append('language', language);
    form.append('response_format', 'json');
    form.append('temperature', '0');
    let res: Response;
    try {
      res = await f(deps.cloud?.endpoint ?? CLOUD_ENDPOINT, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(30_000) });
    } catch (e) {
      throw new Error(`Transcription impossible (réseau) : ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!res.ok) {
      const body = (await res.text().catch(() => '')).slice(0, 300);
      throw new Error(res.status === 401 ? 'Clé Groq refusée (401).' : res.status === 429 ? 'Limite gratuite de Groq atteinte (429) : réessaie dans un instant.' : `Transcription refusée (HTTP ${res.status}) ${body}`);
    }
    const j = (await res.json().catch(() => null)) as { text?: unknown } | null;
    return typeof j?.text === 'string' ? j.text.trim() : '';
  }

  let busy = false;
  reg.handle('voice:transcribe', z.object({ wavBase64: z.string().min(100).max(Math.ceil((WAV_MAX_BYTES * 4) / 3) + 8), engine: z.enum(['cloud', 'whisper', 'windows']).optional() }), async (i): Promise<Transcription> => {
    const wav = Buffer.from(i.wavBase64, 'base64');
    if (wav.length > WAV_MAX_BYTES) throw new Error('Enregistrement trop long.');
    if (!looksLikeWav(wav)) throw new Error('Audio invalide : un fichier WAV est attendu.');
    if (busy) throw new Error('Une transcription est déjà en cours.');
    const s = settings();
    const engine: SttEngine = i.engine ?? s.engine;
    busy = true;
    const t0 = Date.now();
    const file = join(deps.tempDir, `stt_${randomUUID()}.wav`);
    try {
      await mkdir(deps.tempDir, { recursive: true });
      await writeFile(file, wav);
      let text: string;
      if (engine === 'cloud') {
        const c = cloudState(s);
        if (c.problem || !deps.cloud) throw new Error(c.problem ?? 'Transcription par API indisponible.');
        text = await cloudTranscribe(wav, s.language, deps.cloud.keyFor()!);
        deps.cloud.noteSent('audio de la voix (transcription)', Math.round(wav.length / 32000)); // approx. : secondes d'audio
        logger.audit('voice', `Audio envoyé à Groq pour transcription (${(wav.length / 32000).toFixed(1)} s)`);
      } else if (engine === 'windows') {
        if (platform !== 'win32') throw new UnsupportedPlatformError();
        text = (await runWin(WINDOWS_STT_SCRIPT, { AURA_WAV: file, AURA_LANG: s.language })).trim();
      } else {
        const w = await whisperState(s);
        if (!w.ready) throw new Error(w.problem ?? 'Whisper non configuré.');
        const r = await exe(s.whisperPath!, whisperArgs(s.modelPath!, file, s.language, Math.floor(cpus().length / 2)), 120_000);
        if (r.code !== 0) throw new Error(`whisper.cpp a échoué : ${(r.err || r.out).trim().split('\n').slice(-2).join(' ').slice(0, 300)}`);
        text = cleanWhisperOutput(r.out);
      }
      // Les moteurs « inventent » parfois du texte sur du bruit : on ne le renvoie pas.
      if (isHallucination(text)) text = '';
      logger.info('voice', `Transcription (${engine}) : ${text.length} caractères en ${Date.now() - t0} ms`);
      return { text, engine, ms: Date.now() - t0 };
    } finally {
      busy = false;
      void rm(file, { force: true });
    }
  });
}

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Transcription, VoiceStatus } from '../src/shared/types';
import { Logger } from '../src/main/core/logger';
import { Registry } from '../src/main/core/registry';
import { registerVoiceModule } from '../src/main/modules/voice';
import { cleanWhisperOutput, isHallucination, looksLikeWav, whisperArgs } from '../src/main/modules/voice/stt';
import { SAMPLE_RATE, Vad, downsample, encodeWav, matchWake, rms, toBase64 } from '../src/renderer/audio';

const tone = (sec: number, amp = 0.3, rate = SAMPLE_RATE) => Float32Array.from({ length: Math.floor(sec * rate) }, (_, i) => amp * Math.sin((2 * Math.PI * 220 * i) / rate));
const quiet = (sec: number) => Float32Array.from({ length: Math.floor(sec * SAMPLE_RATE) }, () => (Math.random() - 0.5) * 0.004);
const blocks = (s: Float32Array, n = 1024) => Array.from({ length: Math.ceil(s.length / n) }, (_, i) => s.subarray(i * n, (i + 1) * n));

describe('audio : WAV et rééchantillonnage', () => {
  it('produit un WAV PCM 16 bits mono valide', () => {
    const wav = encodeWav(tone(0.5));
    const buf = Buffer.from(wav);
    expect(looksLikeWav(buf)).toBe(true);
    expect(buf.readUInt32LE(24)).toBe(16000);
    expect(buf.readUInt16LE(22)).toBe(1);
    expect(buf.readUInt16LE(34)).toBe(16);
    expect(buf.length).toBe(44 + 8000 * 2);
  });
  it('écrête sans déborder', () => {
    const b = Buffer.from(encodeWav(Float32Array.from([2, -2, 0])));
    expect(b.readInt16LE(44)).toBe(32767);
    expect(b.readInt16LE(46)).toBe(-32768);
  });
  it('rééchantillonne 48 kHz → 16 kHz', () => {
    const out = downsample(tone(1, 0.3, 48000), 48000);
    expect(out.length).toBe(16000);
    expect(rms(out)).toBeGreaterThan(0.15);
  });
  it('base64 aller-retour', () => {
    const wav = encodeWav(tone(0.2));
    expect(Buffer.from(toBase64(wav), 'base64').equals(Buffer.from(wav))).toBe(true);
  });
});

describe('détection de parole', () => {
  const run = (s: Float32Array) => {
    const v = new Vad();
    return blocks(s).map((b) => v.push(b)).filter((x): x is Float32Array => x !== null);
  };
  it('ignore le silence et le bruit de fond', () => {
    expect(run(quiet(3))).toHaveLength(0);
  });
  it('isole une phrase entourée de silence, avec un peu de marge avant', () => {
    const s = new Float32Array([...quiet(1), ...tone(1.5), ...quiet(2)]);
    const out = run(s);
    expect(out).toHaveLength(1);
    expect(out[0]!.length / SAMPLE_RATE).toBeGreaterThan(1.4);
    expect(out[0]!.length / SAMPLE_RATE).toBeLessThan(3);
  });
  it('sépare deux phrases', () => {
    const s = new Float32Array([...quiet(1), ...tone(1), ...quiet(1.5), ...tone(1), ...quiet(1.5)]);
    expect(run(s)).toHaveLength(2);
  });
  it('rejette un claquement trop court', () => {
    expect(run(new Float32Array([...quiet(1), ...tone(0.15), ...quiet(2)]))).toHaveLength(0);
  });
  it('coupe une phrase interminable à la durée maximale', () => {
    expect(run(new Float32Array([...quiet(0.5), ...tone(25)])).length).toBeGreaterThanOrEqual(1);
  });
  it('flush renvoie la phrase en cours lors d’un arrêt manuel', () => {
    const v = new Vad();
    for (const b of blocks(new Float32Array([...quiet(0.5), ...tone(1)]))) v.push(b);
    expect(v.flush()?.length).toBeGreaterThan(SAMPLE_RATE * 0.9);
  });
});

describe('mot d’activation', () => {
  it('reconnaît le mot au début et renvoie la commande', () => {
    expect(matchWake('Aura, ouvre le moniteur', 'aura')).toBe('ouvre le moniteur');
    expect(matchWake('Dis Aura quelle heure est-il ?', 'Aura')).toBe('quelle heure est il');
    expect(matchWake('  AURA  ', 'aura')).toBe('');
  });
  it('ignore une phrase sans mot d’activation ou avec le mot trop loin', () => {
    expect(matchWake('bonjour tout le monde', 'aura')).toBeNull();
    expect(matchWake('je parle de la belle aura de ce lieu et plus', 'aura')).toBeNull();
    expect(matchWake('', 'aura')).toBeNull();
  });
  it('gère les accents et un mot composé', () => {
    expect(matchWake('Hé Éléa, lance la musique', 'hé éléa')).toBe('lance la musique');
  });
});

describe('sortie de reconnaissance', () => {
  it('nettoie les balises de bruit', () => {
    expect(cleanWhisperOutput(' [BLANK_AUDIO]\n Bonjour  tout le monde (musique)\n')).toBe('Bonjour tout le monde');
  });
  it('écarte les hallucinations classiques', () => {
    for (const t of ['', 'a', 'Sous-titrage ST’ 501', 'Merci d’avoir regardé cette vidéo', '...']) expect(isHallucination(t)).toBe(true);
    expect(isHallucination('Quelle est la météo ?')).toBe(false);
  });
  it('construit les arguments whisper.cpp', () => {
    expect(whisperArgs('m.bin', 'a.wav', 'fr', 4)).toEqual(['-m', 'm.bin', '-f', 'a.wav', '-l', 'fr', '-nt', '-np', '-t', '4']);
  });
});

describe('module voix (faux whisper.cpp)', () => {
  let dir: string;
  let reg: Registry;
  let fake: string;
  let model: string;
  const wavB64 = toBase64(encodeWav(tone(1)));
  let cloudKey: string | null = null;
  const sent: [string, number][] = [];
  const seen: { auth: string | null; fields: Record<string, string>; size: number }[] = [];
  let cloudStatus = 200;
  const fakeFetch = async (_u: string, init: RequestInit) => {
    const fd = init.body as FormData;
    seen.push({ auth: (init.headers as Record<string, string>).Authorization ?? null, fields: { model: String(fd.get('model')), language: String(fd.get('language')), response_format: String(fd.get('response_format')) }, size: (fd.get('file') as Blob).size });
    return new Response(cloudStatus === 200 ? JSON.stringify({ text: ' Bonjour Groq ' }) : 'nope', { status: cloudStatus });
  };
  const call = async <T>(ch: string, p?: unknown) => (await reg.invoke(ch, p)) as { ok: boolean; data: T; error?: string };

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'aura-voice-'));
    mkdirSync(join(dir, 'bin'));
    fake = join(dir, 'bin', 'whisper-cli');
    
    writeFileSync(fake, `#!/bin/sh
if [ "$1" = "-h" ]; then echo "usage: whisper-cli [options]"; exit 0; fi
while [ $# -gt 0 ]; do case "$1" in -f) F="$2";; -l) L="$2";; -m) M="$2";; esac; shift; done
[ -f "$M" ] || { echo "no model" >&2; exit 3; }
head -c 4 "$F" | grep -q RIFF || { echo "bad wav" >&2; exit 4; }
echo " [BLANK_AUDIO]"
echo " Bonjour depuis $L"
`);
    chmodSync(fake, 0o755);
    model = join(dir, 'ggml-test.bin');
    writeFileSync(model, Buffer.alloc(6 * 1024 * 1024));
    reg = new Registry({ logger: new Logger(join(dir, 'logs')), paths: { data: dir }, emit: () => undefined, confirm: async () => true });
    registerVoiceModule(reg, { tempDir: join(dir, 'tmp'), platform: 'linux', cloud: { keyFor: () => cloudKey, noteSent: (c, n) => void sent.push([c, n]), fetchImpl: fakeFetch as unknown as typeof fetch } });
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('signale honnêtement que rien n’est configuré (moteur par défaut : API, sans clé ni autorisation)', async () => {
    const s = (await call<VoiceStatus>('voice:status')).data;
    expect(s.settings.engine).toBe('cloud');
    expect(s.ready).toBe(false);
    expect(s.problem).toMatch(/clé groq/i);
  });
  it('API : refuse sans autorisation explicite, n’envoie rien tant que ce n’est pas autorisé', async () => {
    cloudKey = 'gsk_test_key_123';
    expect((await call<VoiceStatus>('voice:status')).data.problem).toMatch(/autorisation|Coche/i);
    const r = await call('voice:transcribe', { wavBase64: wavB64 });
    expect(r.ok).toBe(false);
    expect(seen).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });
  it('API : une fois autorisée, envoie le WAV à Groq (clé, modèle, langue), journalise l’envoi et nettoie le texte', async () => {
    await call('voice:setup', { cloudConsent: true });
    const t = (await call<Transcription>('voice:transcribe', { wavBase64: wavB64 })).data;
    expect(t).toMatchObject({ text: 'Bonjour Groq', engine: 'cloud' });
    expect(seen[0]).toMatchObject({ auth: 'Bearer gsk_test_key_123', fields: { model: 'whisper-large-v3-turbo', language: 'fr', response_format: 'json' } });
    expect(seen[0]!.size).toBeGreaterThan(30000);
    expect(sent).toHaveLength(1);
    expect(sent[0]![0]).toMatch(/audio/);
  });
  it('API : erreurs lisibles (clé refusée, limite gratuite)', async () => {
    cloudStatus = 401;
    expect((await call('voice:transcribe', { wavBase64: wavB64 })).error).toMatch(/401/);
    cloudStatus = 429;
    expect((await call('voice:transcribe', { wavBase64: wavB64 })).error).toMatch(/Limite gratuite/);
    cloudStatus = 200;
  });
  it('retire la clé : plus d’envoi possible', async () => {
    cloudKey = null;
    const n = seen.length;
    expect((await call('voice:transcribe', { wavBase64: wavB64 })).ok).toBe(false);
    expect(seen.length).toBe(n);
  });
  it('refuse un programme qui n’est pas whisper.cpp ou un mauvais modèle', async () => {
    expect((await call('voice:setup', { whisperPath: '/bin/ls' })).ok).toBe(false);
    expect((await call('voice:setup', { whisperPath: 'whisper-cli' })).ok).toBe(false);
    expect((await call('voice:setup', { modelPath: join(dir, 'absent.bin') })).ok).toBe(false);
    expect((await call('voice:setup', { language: 'fr; rm -rf' })).ok).toBe(false);
  });
  it('configure puis transcrit un enregistrement', async () => {
    const st = (await call<VoiceStatus>('voice:setup', { engine: 'whisper', whisperPath: fake, modelPath: model, language: 'fr' })).data;
    expect(st.ready).toBe(true);
    const t = (await call<Transcription>('voice:transcribe', { wavBase64: wavB64 })).data;
    expect(t.text).toBe('Bonjour depuis fr');
    expect(t.engine).toBe('whisper');
  });
  it('refuse un audio qui n’est pas un WAV, ou trop gros', async () => {
    expect((await call('voice:transcribe', { wavBase64: Buffer.alloc(500, 1).toString('base64') })).error).toMatch(/WAV/);
    expect((await call('voice:transcribe', { wavBase64: 'A'.repeat(12_000_000) })).ok).toBe(false);
  });
  it('le moteur Windows est refusé hors Windows', async () => {
    expect((await call('voice:transcribe', { wavBase64: wavB64, engine: 'windows' })).ok).toBe(false);
  });
  it('mémorise la langue, le mot d’activation et l’envoi automatique', async () => {
    await call('voice:setup', { wakeWord: 'Jarvis', autoSend: false });
    const s = (await call<VoiceStatus>('voice:status')).data.settings;
    expect(s.wakeWord).toBe('Jarvis');
    expect(s.autoSend).toBe(false);
  });
});

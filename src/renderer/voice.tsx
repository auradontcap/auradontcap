import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Transcription, VoiceStatus } from '../shared/types';
import { call } from './api';
import { holoSignal } from './components/holoSignal';
import { useChat } from './chat';
import { SAMPLE_RATE, Vad, concat, downsample, encodeWav, matchWake, rms, toBase64 } from './audio';

export type VoiceMode = 'off' | 'once' | 'wake';

interface VoiceCtx {
  status: VoiceStatus | null;
  refresh: () => Promise<void>;
  mode: VoiceMode;
  
  level: number;
  transcribing: boolean;
  heard: string;
  error: string | null;
  
  draft: string | null;
  clearDraft: () => void;
  
  toggleOnce: () => void;
  toggleWake: () => void;
  stop: () => void;
  deviceId: string;
  setDeviceId: (id: string) => void;
  
  test: () => Promise<Transcription>;
}

const Ctx = createContext<VoiceCtx | null>(null);
export const useVoice = (): VoiceCtx => {
  const v = useContext(Ctx);
  if (!v) throw new Error('VoiceProvider manquant');
  return v;
};

const lsGet = (k: string, d: string) => {
  try {
    return localStorage.getItem(k) ?? d;
  } catch {
    return d;
  }
};

export function VoiceProvider({ children }: { children: ReactNode }) {
  const chat = useChat();
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  const [mode, setMode] = useState<VoiceMode>('off');
  const [level, setLevel] = useState(0);
  const [transcribing, setTranscribing] = useState(false);
  const [heard, setHeard] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [deviceId, setDeviceIdState] = useState(lsGet('micDevice', ''));

  const modeRef = useRef<VoiceMode>('off');
  const statusRef = useRef<VoiceStatus | null>(null);
  const chatRef = useRef(chat);
  chatRef.current = chat;
  statusRef.current = status;
  const cap = useRef<{ stream: MediaStream; ctx: AudioContext; node: ScriptProcessorNode; vad: Vad } | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const armedUntil = useRef(0);
  const testResolve = useRef<((s: Float32Array | null) => void) | null>(null);

  const refresh = useCallback(async () => {
    try {
      setStatus(await call<VoiceStatus>('voice:status'));
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => void refresh(), [refresh]);

  const teardown = useCallback(() => {
    const c = cap.current;
    cap.current = null;
    if (!c) return;
    c.node.disconnect();
    c.stream.getTracks().forEach((t) => t.stop());
    void c.ctx.close().catch(() => undefined);
    setLevel(0);
    holoSignal.mic = 0;
  }, []);

  const deliver = useCallback(async (text: string) => {
    const s = statusRef.current?.settings;
    const t = text.trim();
    if (!t) return;
    if (modeRef.current === 'wake') {
      const rest = matchWake(t, s?.wakeWord ?? 'aura');
      const armed = Date.now() < armedUntil.current;
      if (rest === null && !armed) return; 
      armedUntil.current = 0;
      if (rest === '' ) {
        armedUntil.current = Date.now() + 8000; 
        setHeard('Je t’écoute…');
        return;
      }
      const cmd = rest ?? t;
      setHeard(cmd);
      if (s?.autoSend ?? true) void chatRef.current.send(cmd, { spoken: s?.speakReplies ?? true });
      else setDraft(cmd);
      return;
    }
    setHeard(t);
    if (s?.autoSend ?? true) void chatRef.current.send(t, { spoken: s?.speakReplies ?? true });
    else setDraft(t);
  }, []);

  const handleUtterance = useCallback(
    (samples: Float32Array) => {
      const wav = encodeWav(samples);
      queue.current = queue.current.then(async () => {
        setTranscribing(true);
        try {
          const r = await call<Transcription>('voice:transcribe', { wavBase64: toBase64(wav) });
          setError(null);
          await deliver(r.text);
        } catch (e) {
          setError((e as Error).message);
        } finally {
          setTranscribing(false);
        }
      });
    },
    [deliver],
  );

  const begin = useCallback(
    async (m: VoiceMode) => {
      if (cap.current) return;
      setError(null);
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { deviceId: deviceId ? { exact: deviceId } : undefined, echoCancellation: true, noiseSuppression: true, channelCount: 1 },
        });
        const ctx = new AudioContext();
        const src = ctx.createMediaStreamSource(stream);
        const node = ctx.createScriptProcessor(4096, 1, 1);
        const vad = new Vad();
        node.onaudioprocess = (ev) => {
          const raw = ev.inputBuffer.getChannelData(0);
          const lv = Math.min(1, rms(raw) * 6);
          holoSignal.mic = lv;
          setLevel(lv);
          
          if (chatRef.current.holo === 'speaking') {
            vad.reset();
            return;
          }
          const out = vad.push(downsample(new Float32Array(raw), ctx.sampleRate, SAMPLE_RATE));
          if (!out) return;
          if (testResolve.current) {
            testResolve.current(out);
            testResolve.current = null;
            return;
          }
          handleUtterance(out);
          if (modeRef.current === 'once') {
            modeRef.current = 'off';
            setMode('off');
            teardown();
          }
        };
        src.connect(node);
        node.connect(ctx.destination); 
        cap.current = { stream, ctx, node, vad };
        modeRef.current = m;
        setMode(m);
      } catch (e) {
        const err = e as DOMException;
        setError(
          err.name === 'NotFoundError'
            ? 'Aucun microphone détecté.'
            : err.name === 'NotAllowedError'
              ? 'Accès au microphone refusé par Windows (Paramètres > Confidentialité > Microphone).'
              : `Micro indisponible : ${err.message}`,
        );
        modeRef.current = 'off';
        setMode('off');
      }
    },
    [deviceId, handleUtterance, teardown],
  );

  const stop = useCallback(() => {
    const vad = cap.current?.vad;
    const rest = vad?.flush();
    if (rest && modeRef.current !== 'off') handleUtterance(rest);
    modeRef.current = 'off';
    setMode('off');
    teardown();
  }, [handleUtterance, teardown]);

  useEffect(() => () => teardown(), [teardown]);

  const value = useMemo<VoiceCtx>(
    () => ({
      status,
      refresh,
      mode,
      level,
      transcribing,
      heard,
      error,
      draft,
      clearDraft: () => setDraft(null),
      toggleOnce: () => (modeRef.current === 'off' ? void begin('once') : stop()),
      toggleWake: () => (modeRef.current === 'wake' ? stop() : void begin('wake')),
      stop,
      deviceId,
      setDeviceId: (id) => {
        setDeviceIdState(id);
        try {
          localStorage.setItem('micDevice', id);
        } catch {
          /* stockage indisponible */
        }
      },
      test: async () => {
        if (cap.current) stop();
        const phrase = new Promise<Float32Array | null>((res) => {
          testResolve.current = res;
          setTimeout(() => {
            if (testResolve.current === res) {
              testResolve.current = null;
              res(null);
            }
          }, 15000);
        });
        await begin('once');
        const s = await phrase;
        modeRef.current = 'off';
        setMode('off');
        teardown();
        if (!s) throw new Error('Aucune parole détectée pendant 15 secondes.');
        const r = await call<Transcription>('voice:transcribe', { wavBase64: toBase64(encodeWav(concat([s]))) });
        return r;
      },
    }),
    [status, refresh, mode, level, transcribing, heard, error, draft, begin, stop, deviceId, teardown],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

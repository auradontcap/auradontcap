import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ChatEvent, ChatMessage, Conversation, TaskKind } from '../shared/types';
import { call, on } from './api';
import type { HoloState } from './components/Hologram';
import { ACTIONS_PROMPT } from './actions';
import { holoSignal } from './components/holoSignal';
import { cleanForSpeech } from './speech';

export interface Shown extends ChatMessage {
  meta?: string;
}

interface ChatCtx {
  msgs: Shown[];
  busy: boolean;
  error: string | null;
  
  notice: string | null;
  task: TaskKind;
  setTask: (t: TaskKind) => void;
  withSys: boolean;
  setWithSys: (v: boolean) => void;
  
  target: string;
  setTarget: (v: string) => void;
  fallback: boolean;
  setFallback: (v: boolean) => void;
  useMemory: boolean;
  setUseMemory: (v: boolean) => void;
  
  actions: boolean;
  setActions: (v: boolean) => void;
  speakAloud: boolean;
  setSpeakAloud: (v: boolean) => void;
  voices: SpeechSynthesisVoice[];
  voiceURI: string;
  setVoiceURI: (v: string) => void;
  holo: HoloState;
  convId: string | null;
  
  send: (text: string, opts?: { spoken?: boolean }) => Promise<void>;
  stop: () => void;
  
  newChat: () => void;
  
  open: (id: string) => Promise<void>;
}

const Ctx = createContext<ChatCtx | null>(null);
export const useChat = (): ChatCtx => {
  const c = useContext(Ctx);
  if (!c) throw new Error('ChatProvider manquant');
  return c;
};

const lsGet = (k: string, d: string): string => {
  try {
    return localStorage.getItem(k) ?? d;
  } catch {
    return d;
  }
};
const lsSet = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    
  }
};





export function ChatProvider({ children }: { children: ReactNode }) {
  const [msgs, setMsgsState] = useState<Shown[]>([]);
  const msgsRef = useRef<Shown[]>([]);
  const setMsgs = useCallback((fn: (m: Shown[]) => Shown[]) => {
    msgsRef.current = fn(msgsRef.current);
    setMsgsState(msgsRef.current);
  }, []);
  const [convId, setConvIdState] = useState<string | null>(null);
  const convRef = useRef<string | null>(null);
  const setConv = useCallback((id: string | null) => {
    convRef.current = id;
    setConvIdState(id);
  }, []);

  const [busy, setBusy] = useState(false);
  const [gotChunk, setGotChunk] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [task, setTask] = useState<TaskKind>('conversation');
  const [withSys, setWithSys] = useState(false);
  const [target, setTargetState] = useState(lsGet('modelTarget', ''));
  const [fallback, setFallbackState] = useState(lsGet('autoFallback', '1') === '1');
  const [actions, setActionsState] = useState(lsGet('aiActions', '1') === '1');
  const [useMemory, setUseMemoryState] = useState(lsGet('useMemory', '1') === '1');
  const [speakAloud, setSpeakAlouds] = useState(lsGet('speakAloud', '0') === '1');
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [voiceURI, setVoiceURIState] = useState(lsGet('voiceURI', ''));
  const [speaking, setSpeaking] = useState(false);
  const streamRef = useRef<string | null>(null);
  const textRef = useRef('');
  const spokenNext = useRef(false);
  const speakRef = useRef({ on: speakAloud, uri: voiceURI, voices });
  speakRef.current = { on: speakAloud, uri: voiceURI, voices };

  useEffect(() => {
    if (!('speechSynthesis' in window)) return;
    const load = () => {
      const v = window.speechSynthesis.getVoices();
      v.sort((a, b) => Number(b.lang.startsWith('fr')) - Number(a.lang.startsWith('fr')) || a.name.localeCompare(b.name));
      setVoices(v);
    };
    load();
    window.speechSynthesis.addEventListener('voiceschanged', load);
    return () => window.speechSynthesis.removeEventListener('voiceschanged', load);
  }, []);

  const speak = useCallback((text: string) => {
    text = cleanForSpeech(text);
    if (!('speechSynthesis' in window) || !text) return;
    const { uri, voices: vs } = speakRef.current;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    const v = vs.find((x) => x.voiceURI === uri) ?? vs.find((x) => x.lang.startsWith('fr'));
    if (v) {
      u.voice = v;
      u.lang = v.lang;
    } else u.lang = 'fr-FR';
    u.onstart = () => setSpeaking(true);
    u.onboundary = () => {
      holoSignal.speech = 1;
    };
    u.onend = () => setSpeaking(false);
    u.onerror = () => setSpeaking(false);
    window.speechSynthesis.speak(u);
  }, []);

  
  const persist = useCallback(() => {
    const id = convRef.current;
    if (!id) return;
    const messages = msgsRef.current
      .filter((m): m is Shown & { role: 'user' | 'assistant' } => m.role !== 'system' && m.content.trim().length > 0)
      .map(({ role, content, meta }) => ({ role, content, ...(meta ? { meta } : {}) }));
    if (messages.length === 0) return;
    const title = messages.find((m) => m.role === 'user')?.content ?? 'Nouvelle conversation';
    call('conv:save', { id, title, messages }).catch((e: unknown) =>
      setError(`Conversation non enregistrée : ${e instanceof Error ? e.message : String(e)}`),
    );
  }, []);

  useEffect(
    () =>
      on<ChatEvent>('ai:chat:event', (e) => {
        if (e.streamId !== streamRef.current) return;
        if (e.type === 'notice') {
          setNotice(e.text ?? null);
          if (e.meta) {
            const meta = e.meta;
            setMsgs((m) => {
              const copy = [...m];
              const l = copy[copy.length - 1];
              if (l?.role === 'assistant') copy[copy.length - 1] = { ...l, meta };
              return copy;
            });
          }
          return;
        }
        setNotice(null);
        if (e.type === 'chunk' && e.text) {
          const t = e.text;
          textRef.current += t;
          setGotChunk(true);
          setMsgs((m) => {
            const copy = [...m];
            const l = copy[copy.length - 1];
            if (l?.role === 'assistant') copy[copy.length - 1] = { ...l, content: l.content + t };
            return copy;
          });
        } else if (e.type === 'done') {
          setBusy(false);
          streamRef.current = null;
          persist();
          if (speakRef.current.on || spokenNext.current) speak(textRef.current);
          spokenNext.current = false;
        } else if (e.type === 'error') {
          setBusy(false);
          // Un arrêt demandé par l'utilisateur n'est pas une erreur.
          if (e.error !== 'Interrompu') setError(e.error ?? 'Erreur');
          streamRef.current = null;
          persist();
        }
      }),
    [speak, setMsgs, persist],
  );

  const send = useCallback(
    async (raw: string, opts?: { spoken?: boolean }) => {
      const text = raw.trim();
      if (!text || busy) return;
      spokenNext.current = !!opts?.spoken;
      setError(null);
      setNotice(null);
      setGotChunk(false);
      textRef.current = '';
      if ('speechSynthesis' in window) window.speechSynthesis.cancel();
      if (!convRef.current) setConv(crypto.randomUUID());
      const history: ChatMessage[] = [...msgsRef.current.filter((m) => m.content.trim()).map(({ role, content }) => ({ role, content })), { role: 'user', content: text }];
      if (actions) history.unshift({ role: 'system', content: ACTIONS_PROMPT });
      setMsgs((m) => [...m, { role: 'user', content: text }, { role: 'assistant', content: '' }]);
      persist();
      const streamId = crypto.randomUUID();
      streamRef.current = streamId;
      setBusy(true);
      try {
        const r = await call<{ providerLabel: string; modelId: string; reason: string }>('ai:chat:start', {
          streamId,
          task,
          messages: history,
          includeSystemContext: withSys,
          useMemory,
          fallback,
          ...(target.includes('::') ? { target: { providerId: target.split('::')[0], modelId: target.slice(target.indexOf('::') + 2) } } : {}),
        });
        setMsgs((m) => {
          const copy = [...m];
          const l = copy[copy.length - 1];
          if (l) copy[copy.length - 1] = { ...l, meta: `${r.providerLabel} · ${r.modelId} · ${r.reason}` };
          return copy;
        });
      } catch (e) {
        setBusy(false);
        setNotice(null);
        streamRef.current = null;
        setMsgs((m) => m.slice(0, -1));
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [busy, task, withSys, useMemory, actions, fallback, target, persist, setConv, setMsgs],
  );

  const stop = useCallback(() => {
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    setSpeaking(false);
    if (streamRef.current) void call('ai:chat:cancel', { streamId: streamRef.current }).catch(() => undefined);
  }, []);

  /** Interrompt tout et se détache du flux en cours : ses derniers événements seront ignorés. */
  const detach = useCallback(() => {
    stop();
    streamRef.current = null;
    setBusy(false);
    setError(null);
  }, [stop]);

  const newChat = useCallback(() => {
    detach();
    setMsgs(() => []);
    setConv(null);
  }, [detach, setMsgs, setConv]);

  const open = useCallback(
    async (id: string) => {
      detach();
      const c = await call<Conversation>('conv:get', { id });
      setMsgs(() => c.messages.map((m) => ({ role: m.role, content: m.content, ...(m.meta ? { meta: m.meta } : {}) })));
      setConv(c.id);
    },
    [detach, setMsgs, setConv],
  );

  const value = useMemo<ChatCtx>(
    () => ({
      msgs,
      busy,
      error,
      notice,
      task,
      setTask,
      withSys,
      setWithSys,
      target,
      setTarget: (v) => {
        setTargetState(v);
        lsSet('modelTarget', v);
      },
      fallback,
      setFallback: (v) => {
        setFallbackState(v);
        lsSet('autoFallback', v ? '1' : '0');
      },
      useMemory,
      actions,
      setActions: (v) => {
        setActionsState(v);
        lsSet('aiActions', v ? '1' : '0');
      },
      setUseMemory: (v) => {
        setUseMemoryState(v);
        lsSet('useMemory', v ? '1' : '0');
      },
      speakAloud,
      setSpeakAloud: (v) => {
        setSpeakAlouds(v);
        lsSet('speakAloud', v ? '1' : '0');
        if (!v && 'speechSynthesis' in window) window.speechSynthesis.cancel();
      },
      voices,
      voiceURI,
      setVoiceURI: (v) => {
        setVoiceURIState(v);
        lsSet('voiceURI', v);
      },
      holo: speaking ? 'speaking' : busy ? (gotChunk ? 'speaking' : 'thinking') : 'idle',
      convId,
      send,
      stop,
      newChat,
      open,
    }),
    [msgs, busy, error, notice, task, withSys, target, useMemory, actions, fallback, speakAloud, voices, voiceURI, speaking, gotChunk, convId, send, stop, newChat, open],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

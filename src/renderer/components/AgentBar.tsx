import { useEffect, useState } from 'react';
import { call, on } from '../api';
import { Icon } from './Icon';

interface Ev { kind: 'start' | 'step' | 'end'; goal?: string; step?: number; max?: number; text?: string; ok?: boolean }


export function AgentBar() {
  const [run, setRun] = useState<{ goal: string; step: number; max: number; text: string } | null>(null);
  const [end, setEnd] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const off = on<Ev>('agent:event', (e) => {
      if (e.kind === 'start') { setEnd(null); setRun({ goal: e.goal ?? '', step: 0, max: e.max ?? 0, text: 'Démarrage…' }); }
      else if (e.kind === 'step') setRun((r) => (r ? { ...r, step: e.step ?? r.step, max: e.max ?? r.max, text: e.text ?? '' } : r));
      else {
        setRun(null);
        setEnd({ ok: !!e.ok, text: e.text ?? '' });
        clearTimeout(t);
        t = setTimeout(() => setEnd(null), 15_000);
      }
    });
    return () => { off(); clearTimeout(t); };
  }, []);
  if (!run && !end) return null;
  return (
    <div className={`agentbar ${run ? 'live' : end?.ok ? 'ok' : 'bad'}`} role="status" aria-live="polite">
      <Icon name={run ? 'zap' : end?.ok ? 'shield' : 'bolt'} size={16} />
      {run ? (
        <>
          <div className="ab-main"><b>L’IA contrôle ton PC</b> · {run.goal}<small>Étape {run.step}/{run.max} — {run.text}</small></div>
          <button className="btn danger" onClick={() => void call('agent:stop').catch(() => undefined)}>Arrêter (Ctrl+Alt+Q)</button>
        </>
      ) : (
        <div className="ab-main"><b>{end?.ok ? 'Agent terminé' : 'Agent arrêté'}</b><small>{end?.text}</small></div>
      )}
    </div>
  );
}

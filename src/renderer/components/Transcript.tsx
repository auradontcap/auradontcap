import { useEffect, useRef, useState } from 'react';
import { call } from '../api';
import { describe, parseProposals, runAction, type Proposal } from '../actions';
import { useChat } from '../chat';
import { Code, CopyButton, Terminal } from './CodeBlock';

export type St = { s: 'done' | 'refused' | 'error'; t: string };

export function ActionCard({ p, state, onState }: { p: Proposal; state?: St; onState: (s: St) => void }) {
  const [busy, setBusy] = useState(false);
  if (!p.action) {
    return <div className="actcard bad">⚠ Proposition ignorée : {p.error}</div>;
  }
  const a = p.action;
  const ps = a.type === 'run_powershell' ? a : null;
  const blocked = ps?.assessment.blocked ?? null;
  const risk = ps?.assessment.risk;
  const run = async () => {
    setBusy(true);
    try {
      onState({ s: 'done', t: await runAction(a, { call, navigate: (page) => window.dispatchEvent(new CustomEvent('aura:navigate', { detail: page })) }) });
    } catch (e) {
      onState({ s: 'error', t: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="actcard" role="group" aria-label="Action proposée par l’IA">
      <div className="label">Action proposée par l’IA{risk && <span className={`risk ${risk}`}>{risk === 'read' ? 'lecture seule' : risk === 'modify' ? 'modifie le PC' : 'sensible'}</span>}</div>
      <div>{describe(a)}</div>
      {ps && (
        <Terminal title="PowerShell — commande exacte" actions={<CopyButton text={ps.script} />}>
          <Code code={ps.script} lang="powershell" />
        </Terminal>
      )}
      {ps && ps.assessment.notes.length > 0 && !blocked && <div className="label">⚠ {ps.assessment.notes.join(' · ')}</div>}
      {blocked && <div className="err" role="alert">⛔ Bloquée : {blocked}</div>}
      {state ? (
        ps && state.s !== 'refused'
          ? <Terminal title={state.s === 'error' ? 'Erreur' : 'Résultat'} tone={state.s === 'error' ? 'bad' : 'ok'}><pre className="tm-pre tm-out">{state.t}</pre></Terminal>
          : <div className={state.s === 'error' ? 'err' : 'ok'} role="status">{state.s === 'done' ? '✓ ' : state.s === 'refused' ? '' : '⚠ '}{state.t}</div>
      ) : (
        <div className="row">
          <button className="btn" disabled={busy || !!blocked} onClick={() => void run()}>{busy ? 'En cours…' : 'Exécuter'}</button>
          <button className="btn ghost" onClick={() => onState({ s: 'refused', t: 'Refusée.' })}>Ignorer</button>
        </div>
      )}
    </div>
  );
}

export function Transcript({ className = '' }: { className?: string }) {
  const { msgs, busy } = useChat();
  const [states, setStates] = useState<Record<string, St>>({});
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }), [msgs]);
  if (msgs.length === 0) return null;
  return (
    <div className={`transcript ${className}`} aria-live="polite">
      {msgs.map((m, i) => {
        const streaming = busy && i === msgs.length - 1;
        // Les propositions ne s'affichent qu'une fois la réponse terminée.
        const parsed = m.role === 'assistant' && !streaming ? parseProposals(m.content) : { text: m.role === 'assistant' ? m.content.replace(/```aura-action[\s\S]*$/, '').trim() : m.content, proposals: [] as Proposal[] };
        return (
          <div key={i} className={`msg ${m.role}`}>
            {parsed.text || (streaming ? <span className="typing"><i /><i /><i /></span> : '')}
            {parsed.proposals.map((p) => {
              const k = `${i}:${p.key}`;
              return <ActionCard key={k} p={p} state={states[k]} onState={(s) => setStates((x) => ({ ...x, [k]: s }))} />;
            })}
            {m.meta && <div className="meta">{m.meta}</div>}
          </div>
        );
      })}
      <div ref={end} />
    </div>
  );
}

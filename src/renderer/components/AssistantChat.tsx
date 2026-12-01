import { useEffect, useRef, useState } from 'react';
import { parseProposals, type Proposal } from '../actions';
import { useChat } from '../chat';
import { splitFences } from '../codeview';
import { renderMarkdown } from '../markdown';
import { CodeBlock } from './CodeBlock';
import { Icon } from './Icon';
import { ActionCard, type St } from './Transcript';

const SUGGESTIONS: { icon: string; title: string; text: string; sys?: boolean }[] = [
  { icon: 'activity', title: 'Diagnostiquer mon PC', text: 'Analyse l’état de mon PC (CPU, RAM, GPU, disques) et dis-moi s’il y a un problème ou quelque chose à optimiser.', sys: true },
  { icon: 'tasks', title: 'Organiser ma journée', text: 'Aide-moi à organiser ma journée : je vais te lister mes priorités et tu me proposes un ordre et des créneaux.' },
  { icon: 'chat', title: 'Programmer avec moi', text: 'J’ai un bug à résoudre. Je te colle mon code et l’erreur, explique-moi la cause puis propose un correctif.' },
  { icon: 'note', title: 'Résumer un texte', text: 'Résume le texte suivant en points clés, puis propose-moi trois actions concrètes :\n\n' },
];

export function EmptyState({ onPick }: { onPick: (text: string, sys?: boolean) => void }) {
  return (
    <div className="ai-empty">
      <h2>Que veux-tu faire aujourd’hui ?</h2>
      <p>Pose une question, ou pars d’une idée. Tu gardes le contrôle : rien ne s’exécute sans ton clic.</p>
      <div className="ai-sugg">
        {SUGGESTIONS.map((s) => (
          <button key={s.title} className="ai-sg" onClick={() => onPick(s.text, s.sys)}>
            <span className="ico"><Icon name={s.icon} size={16} /></span>
            <b>{s.title}</b>
            <small>{s.text.length > 82 ? `${s.text.slice(0, 80)}…` : s.text}</small>
          </button>
        ))}
      </div>
    </div>
  );
}

function CopyBtn({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button className="ai-act" title="Copier la réponse" onClick={() => {
      void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1400); }).catch(() => undefined);
    }}>{done ? 'Copié ✓' : 'Copier'}</button>
  );
}

/** Fil de conversation : bulles distinctes, Markdown sûr (échappé d'abord), actions proposées validées une à une. */
export function AssistantChat() {
  const { msgs, busy } = useChat();
  const [states, setStates] = useState<Record<string, St>>({});
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [msgs]);
  return (
    <div className="ai-scroll" ref={box} aria-live="polite" onScroll={(e) => {
      const el = e.currentTarget;
      stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    }}>
      <div className="ai-thread">
        {msgs.map((m, i) => {
          const streaming = busy && i === msgs.length - 1;
          const parsed = m.role === 'assistant' && !streaming
            ? parseProposals(m.content)
            : { text: m.role === 'assistant' ? m.content.replace(/```aura-action[\s\S]*$/, '').trim() : m.content, proposals: [] as Proposal[] };
          if (m.role === 'user') return <div key={i} className="ai-row me"><div className="ai-bub me">{m.content}</div></div>;
          return (
            <div key={i} className="ai-row">
              <span className="ai-av"><Icon name="zap" size={14} /></span>
              <div className="ai-col">
                <div className="ai-bub">
                  {parsed.text
                    ? splitFences(parsed.text).map((g, k) => g.type === 'code'
                      ? <CodeBlock key={k} code={g.code} lang={g.lang} closed={g.closed || !streaming} />
                      : <div key={k} className="ai-md" dangerouslySetInnerHTML={{ __html: renderMarkdown(g.text) }} />)
                    : streaming ? <span className="typing"><i /><i /><i /></span> : null}
                  {parsed.proposals.map((p) => {
                    const k = `${i}:${p.key}`;
                    return <ActionCard key={k} p={p} state={states[k]} onState={(s) => setStates((x) => ({ ...x, [k]: s }))} />;
                  })}
                </div>
                {!streaming && parsed.text && <div className="ai-foot">{m.meta && <span>{m.meta}</span>}<CopyBtn text={parsed.text} /></div>}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

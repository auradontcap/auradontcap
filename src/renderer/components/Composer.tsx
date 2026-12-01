import { useEffect, useState } from 'react';
import type { TaskKind } from '../../shared/types';
import { useChat } from '../chat';
import { useVoice } from '../voice';
import { Icon } from './Icon';
import { ModelPicker } from './ModelPicker';

export const TASKS: { id: TaskKind; label: string }[] = [
  { id: 'conversation', label: 'Conversation' },
  { id: 'code', label: 'Programmation' },
  { id: 'reasoning', label: 'Raisonnement' },
  { id: 'documents', label: 'Analyse de documents' },
  { id: 'system', label: 'Commandes système' },
];


export function Composer() {
  const c = useChat();
  const v = useVoice();
  const [text, setText] = useState('');
  useEffect(() => {
    if (v.draft) {
      setText(v.draft);
      v.clearDraft();
    }
  }, [v.draft]); 
  const submit = () => {
    if (!text.trim()) return;
    const t = text;
    setText('');
    void c.send(t);
  };
  return (
    <div className="composer-wrap">
      {c.notice && <p className="label" role="status">⏳ {c.notice}</p>}
      {c.error && <p className="err" role="alert" style={{ whiteSpace: 'pre-wrap' }}>⚠ {c.error}</p>}
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Écris ta question…" aria-label="Ta question" />
        <button type="button" className={`btn ghost ${v.mode !== 'off' ? 'rec' : ''}`} onClick={v.toggleOnce} aria-pressed={v.mode === 'once'} title={v.status?.ready ? 'Parler (un clic pour commencer, un clic pour arrêter)' : 'Micro : reconnaissance vocale à configurer (page Voix)'}>
          <Icon name="mic" size={15} />
        </button>
        {c.busy ? (
          <button type="button" className="btn danger" onClick={c.stop}>Stop</button>
        ) : (
          <button type="submit" className="btn" disabled={!text.trim()}><Icon name="send" size={15} /> Envoyer</button>
        )}
      </form>
      <div className="opts">
        <label className="chk"><input type="checkbox" checked={c.speakAloud} onChange={(e) => c.setSpeakAloud(e.target.checked)} />Réponse à voix haute</label>
        <label className="lbl">Voix
          <select value={c.voiceURI} onChange={(e) => c.setVoiceURI(e.target.value)} disabled={!c.voices.length} aria-label="Voix">
            {!c.voices.length && <option value="">aucune voix détectée</option>}
            {c.voices.length > 0 && <option value="">Automatique (français)</option>}
            {c.voices.map((v) => <option key={v.voiceURI} value={v.voiceURI}>{v.name}</option>)}
          </select>
        </label>
        <ModelPicker />
        <label className="lbl" title={c.target ? 'Inutile : un modèle est choisi à la main' : 'Sert à choisir automatiquement le modèle'}>Tâche
          <select disabled={!!c.target} value={c.task} onChange={(e) => c.setTask(e.target.value as TaskKind)} aria-label="Type de tâche">
            {TASKS.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
          </select>
        </label>
        <label className="chk" title="Ajoute un résumé CPU/RAM/GPU/disques au message envoyé au fournisseur"><input type="checkbox" checked={c.withSys} onChange={(e) => c.setWithSys(e.target.checked)} />Joindre les mesures du PC</label>
        <label className="chk" title="Envoie au fournisseur vos éléments de mémoire actifs (page Mémoire). Journalisé dans Confidentialité."><input type="checkbox" checked={c.useMemory} onChange={(e) => c.setUseMemory(e.target.checked)} />Utiliser ma mémoire</label>
        <label className="chk" title="Ajoute une consigne au message envoyé au fournisseur. L'IA peut alors proposer des actions (créer tâche/note/événement, ouvrir une page, analyse Defender) ; rien ne s'exécute sans ton clic sur Exécuter."><input type="checkbox" checked={c.actions} onChange={(e) => c.setActions(e.target.checked)} />L’IA peut proposer des actions</label>
        <label className="chk" title="Si le modèle reste surchargé après plusieurs tentatives, essaie un autre modèle du même fournisseur. Journalisé dans Confidentialité."><input type="checkbox" checked={c.fallback} onChange={(e) => c.setFallback(e.target.checked)} />Repli auto si surchargé</label>
        {c.msgs.length > 0 && <button className="btn ghost" onClick={c.newChat} title="Les échanges actuels restent enregistrés dans Conversations"><Icon name="chat" size={14} /> Nouvelle conversation</button>}
      </div>
    </div>
  );
}
